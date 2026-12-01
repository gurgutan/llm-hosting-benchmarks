"""Coordinate VictoriaLogs operations for one search snapshot."""

import asyncio
import logging
import math
from collections.abc import Awaitable, Callable, Iterable
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from time import perf_counter
from typing import Protocol, cast
from uuid import uuid4

from modules.core.deadline_context import deadline_context
from modules.search.aggregation.admission import HeavyAdmission
from modules.search.aggregation.budgets import (
    AggregationBudgets,
    bind_budgets,
    validate_budgeted_rows,
)
from modules.search.aggregation.compiler import CompiledAggregation, compile_aggregation
from modules.search.aggregation.contracts import AggregationResult
from modules.search.aggregation.filters import normalize_aggregation_filter
from modules.search.aggregation.intervals import (
    DEFAULT_MAX_BUCKETS,
    validate_bucket_budget,
)
from modules.search.aggregation.service import (
    as_result,
    normalize_error,
    timeout_result,
)
from modules.search.contracts import (
    AbsoluteTimeRange,
    AggregateBatchRequest,
    AggregateBatchSnapshot,
    AggregateQuerySpec,
    ContextRequest,
    ContextSnapshot,
    FieldRequest,
    FieldSnapshot,
    FieldSpec,
    FieldValue,
    FieldValueRequest,
    FieldValueSnapshot,
    FieldValueSpec,
    HitsSeries,
    HitsSpec,
    LogEvent,
    QuerySpec,
    RelativeTimeRange,
    ResolvedTimeRange,
    SearchHitsRequest,
    SearchHitsSnapshot,
    SearchPageSnapshot,
    SearchRequest,
    SearchSnapshot,
    SearchTimings,
    SearchWarning,
    StreamsSpec,
)
from modules.search.errors import SearchError
from modules.search.singleflight import (
    OperationKey,
    ProducerTimeoutError,
    SingleFlight,
    SourceScope,
)
from modules.search.streams import (
    StreamCatalog,
    StreamCatalogSnapshot,
    StreamSummary,
    compose_widget_filter,
)
from modules.search.time_range import TimeRangeValidationError, validate_time_range

logger = logging.getLogger(__name__)


class VictoriaLogsReader(Protocol):
    """Define the source operations required by search orchestration."""

    async def query_logs(self, spec: QuerySpec, /) -> list[LogEvent]:
        """Return matching log events."""

    async def query_hits(self, spec: HitsSpec, /) -> HitsSeries:
        """Return aggregate hit buckets."""

    async def query_fields(self, spec: FieldSpec, /) -> tuple[str, ...]:
        """Return available field names."""


class VictoriaLogsAggregator(Protocol):
    """Define the source operations required by aggregate orchestration."""

    async def query_aggregate(
        self,
        spec: AggregateQuerySpec,
        /,
    ) -> list[dict[str, str | int | float | bool | None]]:
        """Return aggregate rows."""


class VictoriaLogsSearchBackend(VictoriaLogsReader, VictoriaLogsAggregator, Protocol):
    """Define the full source surface for Search."""


class VictoriaLogsStreamReader(Protocol):
    """Define native source catalogue discovery."""

    async def query_streams(self, spec: StreamsSpec) -> tuple[StreamSummary, ...]:
        """Return bounded native stream identifiers and labels."""


class VictoriaLogsValueReader(Protocol):
    """Define the source operation required by value suggestions."""

    async def query_field_values(
        self, spec: FieldValueSpec, /
    ) -> tuple[FieldValue, ...]:
        """Return bounded values for one field."""


class Search:
    """Build a coherent search snapshot from source operations."""

    def __init__(
        self,
        client: VictoriaLogsReader,
        aggregate_client: VictoriaLogsAggregator | None = None,
        clock: Callable[[], datetime] | None = None,
        request_id_factory: Callable[[], str] | None = None,
        source_id: str = "victorialogs",
        timeout_seconds: int = 8,
        overall_timeout_seconds: float = 10,
        aggregate_timeout_seconds: int = 6,
        aggregate_overall_timeout_seconds: float = 8,
        max_concurrent_aggregates: int | None = 2,
        max_range_seconds: float = 345600,
        timer: Callable[[], float] | None = None,
        count_overall_timeout_seconds: float = 6,
        max_page_offset: int = 9900,
        max_aggregation_buckets: int = DEFAULT_MAX_BUCKETS,
        aggregation_budgets: AggregationBudgets | None = None,
        source_scope: SourceScope | None = None,
        max_inflight_operations: int = 64,
    ) -> None:
        self._client = client
        self._aggregate_client = aggregate_client or cast(
            VictoriaLogsAggregator, client
        )
        self._clock = clock or (lambda: datetime.now(UTC))
        self._request_id_factory = request_id_factory or (lambda: str(uuid4()))
        self._source_id = source_id
        self._timeout_seconds = timeout_seconds
        self._overall_timeout_seconds = overall_timeout_seconds
        self._aggregate_timeout_seconds = aggregate_timeout_seconds
        self._aggregate_overall_timeout_seconds = aggregate_overall_timeout_seconds
        self._aggregation_budgets = aggregation_budgets or AggregationBudgets()
        self._heavy_admission = HeavyAdmission(
            self._aggregation_budgets.heavy_max_concurrent,
            self._aggregation_budgets.heavy_max_queued,
        )
        self._count_overall_timeout_seconds = count_overall_timeout_seconds
        if not math.isfinite(overall_timeout_seconds) or overall_timeout_seconds <= 0:
            raise ValueError("overall_timeout_seconds must be positive and finite")
        if (
            not math.isfinite(aggregate_overall_timeout_seconds)
            or aggregate_overall_timeout_seconds <= 0
        ):
            raise ValueError(
                "aggregate_overall_timeout_seconds must be positive and finite"
            )
        if not math.isfinite(max_range_seconds) or max_range_seconds <= 0:
            raise ValueError("max_range_seconds must be positive and finite")
        if (
            not math.isfinite(count_overall_timeout_seconds)
            or count_overall_timeout_seconds <= 0
        ):
            raise ValueError(
                "count_overall_timeout_seconds must be positive and finite"
            )
        self._max_range_seconds = max_range_seconds
        validate_bucket_budget(max_aggregation_buckets)
        self._max_aggregation_buckets = max_aggregation_buckets
        if (
            isinstance(max_page_offset, bool)
            or not isinstance(max_page_offset, int)
            or max_page_offset < 0
        ):
            raise ValueError("max_page_offset must be a non-negative integer")
        self._max_page_offset = max_page_offset
        if max_concurrent_aggregates is not None and max_concurrent_aggregates <= 0:
            raise ValueError("max_concurrent_aggregates must be positive")
        self._aggregate_batch_capacity = (
            asyncio.Semaphore(max_concurrent_aggregates)
            if max_concurrent_aggregates is not None
            else None
        )
        self._timer = timer or perf_counter
        self._streams = StreamCatalog(source_id)
        self._operation_scope = source_scope or SourceScope(source_id)
        if self._operation_scope.source_id != source_id:
            raise ValueError("source_scope must match source_id")
        self._singleflight = SingleFlight(max_inflight_operations)

    async def aclose(self) -> None:
        """Stop unfinished shared operations during source shutdown."""
        await self._singleflight.aclose()

    async def _query_logs(self, spec: QuerySpec) -> list[LogEvent]:
        return await self._singleflight.run(
            OperationKey.from_spec(self._operation_scope, spec),
            lambda deadline: self._client.query_logs(
                replace(spec, deadline=deadline, request_id=None)
            ),
            producer_timeout_seconds=self._overall_timeout_seconds,
            subscriber_deadline=spec.deadline,
        )

    async def _query_hits(self, spec: HitsSpec) -> HitsSeries:
        try:
            return await self._singleflight.run(
                OperationKey.from_spec(self._operation_scope, spec),
                lambda deadline: self._client.query_hits(
                    replace(spec, deadline=deadline, request_id=None)
                ),
                producer_timeout_seconds=self._count_overall_timeout_seconds,
                subscriber_deadline=spec.deadline,
            )
        except ProducerTimeoutError:
            raise SearchError(
                "UPSTREAM_TIMEOUT",
                "VictoriaLogs did not answer within the allowed time",
                True,
            ) from None

    @property
    def query_limits(self) -> dict[str, float | int]:
        """Expose the server-owned range, pagination and execution limits."""
        return {
            "max_range_seconds": _public_seconds(self._max_range_seconds),
            "max_page_offset": self._max_page_offset,
            "search_deadline_seconds": _public_seconds(self._overall_timeout_seconds),
            "count_deadline_seconds": _public_seconds(
                self._count_overall_timeout_seconds
            ),
            "aggregate_deadline_seconds": _public_seconds(
                self._aggregate_overall_timeout_seconds
            ),
            "max_aggregation_buckets": self._max_aggregation_buckets,
            **self._aggregation_budgets.public_limits(),
        }

    def _deadline(self, seconds: float) -> float:
        """Create a monotonic deadline for one service operation."""
        return perf_counter() + seconds

    async def streams(self) -> StreamCatalogSnapshot:
        """Discover the current source catalogue within the request deadline."""
        request_id = self._request_id_factory()
        end = self._clock()
        try:
            start = end - timedelta(seconds=self._max_range_seconds)
        except (OverflowError, TypeError, ValueError) as error:
            raise SearchError(
                "QUERY_RANGE_INVALID", "Query time range is invalid"
            ) from error
        resolved = ResolvedTimeRange(start=start, end=end)
        _validate_resolved_range(resolved, self._max_range_seconds)
        deadline = self._deadline(self._overall_timeout_seconds)
        streams = await self._within_timeout(
            cast(VictoriaLogsStreamReader, self._client).query_streams(
                StreamsSpec(
                    start=start,
                    end=end,
                    timeout_seconds=self._timeout_seconds,
                    deadline=deadline,
                    request_id=request_id,
                )
            ),
            deadline=deadline,
        )
        return self._streams.snapshot(
            streams,
            resolved_time_range=(resolved.start, resolved.end),
        )

    async def execute(self, request: SearchRequest) -> SearchSnapshot:
        """Execute log and chart queries over one resolved interval."""
        request_id = self._request_id_factory()
        log_context = _search_log_context(request.query) | {
            "request_id": request_id,
            "source_id": self._source_id,
            "operation": "search",
        }
        deadline = self._deadline(self._overall_timeout_seconds)
        try:
            snapshot = await self._within_timeout(
                self._execute(request, request_id, deadline),
                deadline=deadline,
            )
        except asyncio.CancelledError:
            logger.info("search_cancelled", extra=log_context)
            raise
        except SearchError as error:
            logger.warning(
                "search_failed", extra=log_context | {"error_code": error.code}
            )
            raise
        logger.info(
            "search_completed",
            extra=log_context
            | {
                "resolved_start": snapshot.resolved_time_range.start.isoformat(),
                "resolved_end": snapshot.resolved_time_range.end.isoformat(),
                "result_count": len(snapshot.logs),
                "warning_count": len(snapshot.warnings),
                "total_ms": snapshot.timings_ms.total,
                "logs_ms": snapshot.timings_ms.logs,
                "hits_ms": snapshot.timings_ms.hits,
                "range_seconds": _range_seconds(snapshot.resolved_time_range),
            },
        )
        return snapshot

    async def _execute(
        self,
        request: SearchRequest,
        request_id: str,
        deadline: float,
    ) -> SearchSnapshot:
        started = self._timer()
        self._validate_page_offset(request.offset)
        resolved, query = self._search_scope(request)
        logs_spec = QuerySpec(
            query,
            resolved.start,
            resolved.end,
            request.limit + (request.offset is not None),
            self._timeout_seconds,
            offset=request.offset or 0,
            sort_field=request.sort_field if request.offset is not None else None,
            sort_direction=request.sort_direction,
            deadline=deadline,
            request_id=request_id,
        )
        hits_spec = HitsSpec(
            query,
            resolved.start,
            resolved.end,
            _select_step(resolved.end - resolved.start),
            self._timeout_seconds,
            deadline=deadline,
            request_id=request_id,
        )
        logs_timed, hits_timed = await _gather_search_parts(
            self._query_logs(logs_spec),
            self._query_hits(hits_spec),
            self._timer,
        )
        logs_result, logs_ms = logs_timed
        hits_result, hits_ms = hits_timed
        logs = _require_logs(logs_result)
        hits, warnings = _resolve_hits(hits_result)
        return SearchSnapshot(
            request_id=request_id,
            source_id=self._source_id,
            resolved_time_range=resolved,
            logs=tuple(logs[: request.limit]),
            has_next=len(logs) > request.limit,
            total_count=hits.total if not warnings else None,
            hits=hits,
            warnings=warnings,
            timings_ms=SearchTimings(
                total=_elapsed_ms(started, self._timer()),
                logs=logs_ms,
                hits=hits_ms,
            ),
        )

    def _search_scope(
        self, request: SearchRequest | SearchHitsRequest
    ) -> tuple[ResolvedTimeRange, str]:
        """Resolve and validate the shared page and count selection."""
        resolved = _resolve_range(
            request.time_range, self._clock(), self._max_range_seconds
        )
        query = compose_widget_filter(
            self._streams.compile(
                request.query, request.stream_ids, request.stream_revision
            ),
            request.filter_clause,
        )
        return resolved, query

    def _validate_page_offset(self, offset: int | None) -> None:
        """Reject page depths beyond the server policy before upstream work."""
        if offset is not None and offset > self._max_page_offset:
            raise SearchError(
                "PAGE_OFFSET_EXCEEDED",
                f"Глубина страницы превышает допустимый offset ({self._max_page_offset}). "
                "Сузьте запрос или диапазон времени.",
            )

    async def page(self, request: SearchRequest) -> SearchPageSnapshot:
        """Load a sorted page and sentinel without waiting for count."""
        deadline = self._deadline(self._overall_timeout_seconds)
        return await self._within_timeout(self._page(request, deadline), deadline)

    async def _page(
        self, request: SearchRequest, deadline: float
    ) -> SearchPageSnapshot:
        started = self._timer()
        self._validate_page_offset(request.offset)
        resolved, query = self._search_scope(request)
        request_id = self._request_id_factory()
        logs_started = self._timer()
        logs = await self._query_logs(
            QuerySpec(
                query,
                resolved.start,
                resolved.end,
                request.limit + 1,
                self._timeout_seconds,
                offset=request.offset or 0,
                sort_field=request.sort_field,
                sort_direction=request.sort_direction,
                deadline=deadline,
                request_id=request_id,
            )
        )
        finished = self._timer()
        return SearchPageSnapshot(
            request_id=request_id,
            source_id=self._source_id,
            resolved_time_range=resolved,
            logs=tuple(logs[: request.limit]),
            has_next=len(logs) > request.limit,
            warnings=(),
            timings_ms=SearchTimings(
                total=_elapsed_ms(started, finished),
                logs=_elapsed_ms(logs_started, finished),
                hits=0,
            ),
        )

    async def hits(self, request: SearchHitsRequest) -> SearchHitsSnapshot:
        """Count a fixed scope under an independent deadline including queue wait."""
        if not isinstance(request.time_range, AbsoluteTimeRange):
            raise SearchError("QUERY_RANGE_INVALID", "Count requires an absolute range")
        deadline = self._deadline(self._count_overall_timeout_seconds)
        return await self._within_timeout(self._hits(request, deadline), deadline)

    async def _hits(
        self, request: SearchHitsRequest, deadline: float
    ) -> SearchHitsSnapshot:
        started = self._timer()
        resolved, query = self._search_scope(request)
        request_id = self._request_id_factory()
        hits_started = self._timer()
        hits = await self._query_hits(
            HitsSpec(
                query,
                resolved.start,
                resolved.end,
                _select_step(resolved.end - resolved.start),
                self._timeout_seconds,
                deadline=deadline,
                request_id=request_id,
            )
        )
        finished = self._timer()
        return SearchHitsSnapshot(
            request_id=request_id,
            source_id=self._source_id,
            resolved_time_range=resolved,
            hits=hits,
            timings_ms=SearchTimings(
                total=_elapsed_ms(started, finished),
                logs=0,
                hits=_elapsed_ms(hits_started, finished),
            ),
        )

    async def context(self, request: ContextRequest) -> ContextSnapshot:
        """Load log events around one event without aggregate work."""
        deadline = self._deadline(self._overall_timeout_seconds)
        return await self._within_timeout(
            self._context(request, deadline),
            deadline=deadline,
        )

    async def _context(
        self, request: ContextRequest, deadline: float
    ) -> ContextSnapshot:
        offset = timedelta(seconds=5)
        try:
            resolved = ResolvedTimeRange(
                start=request.event_time - offset,
                end=request.event_time + offset,
            )
        except (OverflowError, ValueError, TypeError) as error:
            raise SearchError(
                "QUERY_RANGE_INVALID", "Query time range is invalid"
            ) from error
        _validate_resolved_range(resolved, self._max_range_seconds)
        request_id = self._request_id_factory()
        spec = QuerySpec(
            self._streams.compile(
                request.query, request.stream_ids, request.stream_revision
            ),
            resolved.start,
            resolved.end,
            request.limit,
            self._timeout_seconds,
            deadline=deadline,
            request_id=request_id,
        )
        logs = await self._query_logs(spec)
        return ContextSnapshot(
            request_id=request_id,
            source_id=self._source_id,
            resolved_time_range=resolved,
            logs=tuple(logs),
        )

    async def fields(self, request: FieldRequest) -> FieldSnapshot:
        """Load field names for one explicitly requested interval."""
        deadline = self._deadline(self._overall_timeout_seconds)
        return await self._within_timeout(
            self._fields(request, deadline),
            deadline=deadline,
        )

    async def _fields(self, request: FieldRequest, deadline: float) -> FieldSnapshot:
        resolved = _resolve_range(
            request.time_range, self._clock(), self._max_range_seconds
        )
        request_id = self._request_id_factory()
        spec = FieldSpec(
            self._streams.compile(
                request.query, request.stream_ids, request.stream_revision
            ),
            resolved.start,
            resolved.end,
            request.limit,
            self._timeout_seconds,
            deadline=deadline,
            request_id=request_id,
        )
        fields = await self._client.query_fields(spec)
        return FieldSnapshot(
            request_id=request_id,
            source_id=self._source_id,
            resolved_time_range=resolved,
            fields=fields,
        )

    async def field_values(self, request: FieldValueRequest) -> FieldValueSnapshot:
        """Load bounded, potentially incomplete values for one field."""
        deadline = self._deadline(self._overall_timeout_seconds)
        return await self._within_timeout(
            self._field_values(request, deadline),
            deadline=deadline,
        )

    async def _field_values(
        self, request: FieldValueRequest, deadline: float
    ) -> FieldValueSnapshot:
        resolved = _resolve_range(
            request.time_range, self._clock(), self._max_range_seconds
        )
        request_id = self._request_id_factory()
        fetch_limit = request.limit + 1
        values = await cast(VictoriaLogsValueReader, self._client).query_field_values(
            FieldValueSpec(
                self._streams.compile(
                    request.query, request.stream_ids, request.stream_revision
                ),
                resolved.start,
                resolved.end,
                request.field,
                fetch_limit,
                self._timeout_seconds,
                deadline=deadline,
                request_id=request_id,
            )
        )
        return FieldValueSnapshot(
            request_id=request_id,
            source_id=self._source_id,
            resolved_time_range=resolved,
            values=tuple(values[: request.limit]),
            truncated=len(values) > request.limit,
        )

    async def _within_timeout[T](
        self,
        operation: Awaitable[T],
        deadline: float | None = None,
    ) -> T:
        try:
            if deadline is None:
                deadline = self._deadline(self._overall_timeout_seconds)
            remaining = deadline - perf_counter()
            if not math.isfinite(remaining) or remaining <= 0:
                close = getattr(operation, "close", None)
                if callable(close):
                    close()
                raise TimeoutError
            async with asyncio.timeout(remaining) as timeout:
                with deadline_context(timeout.expired):
                    return await operation
        except TimeoutError:
            raise SearchError(
                "SEARCH_TIMEOUT",
                "Search exceeded the overall request timeout",
                True,
            ) from None

    async def aggregate(self, request: AggregateBatchRequest) -> AggregateBatchSnapshot:
        """Execute a bounded aggregate batch over one resolved interval."""
        deadline = self._deadline(self._aggregate_overall_timeout_seconds)
        resolved = _resolve_range(
            request.time_range,
            self._clock(),
            self._max_range_seconds,
        )
        request_id = self._request_id_factory()
        compiled_by_widget: dict[str, CompiledAggregation] = {}
        cache_key_by_widget: dict[str, str] = {}
        unique_specs: dict[str, CompiledAggregation] = {}
        results: dict[str, AggregationResult] = {}
        try:
            normalized_query = normalize_aggregation_filter(request.query).strip()
        except SearchError as error:
            return AggregateBatchSnapshot(
                request_id=request_id,
                source_id=self._source_id,
                resolved_time_range=resolved,
                results=tuple(
                    normalize_error(widget.widget_id, error)
                    for widget in request.widgets
                ),
            )
        query = self._streams.compile(
            normalized_query, request.stream_ids, request.stream_revision
        )
        for widget in request.widgets:
            try:
                compiled = compile_aggregation(
                    query,
                    widget,
                    resolved,
                    self._max_aggregation_buckets,
                    self._aggregation_budgets.max_groups,
                )
                compiled = bind_budgets(
                    compiled,
                    request.query,
                    widget,
                    resolved.start,
                    resolved.end,
                    self._aggregation_budgets,
                )
            except SearchError as error:
                results[widget.widget_id] = normalize_error(widget.widget_id, error)
                continue
            compiled_by_widget[widget.widget_id] = compiled
            cache_key_by_widget[widget.widget_id] = compiled.cache_key
            unique_specs.setdefault(compiled.cache_key, compiled)
        if not unique_specs:
            return AggregateBatchSnapshot(
                request_id=request_id,
                source_id=self._source_id,
                resolved_time_range=resolved,
                results=tuple(results[widget.widget_id] for widget in request.widgets),
            )
        task_map = {
            cache_key: asyncio.create_task(
                self._run_aggregate(compiled, resolved, deadline, request_id)
            )
            for cache_key, compiled in unique_specs.items()
        }
        try:
            done, pending = await asyncio.wait(
                task_map.values(),
                timeout=max(0, deadline - perf_counter()),
                return_when=asyncio.FIRST_EXCEPTION,
            )
            if any(task.exception() is not None for task in done):
                await _cancel_tasks(pending)
                failure: Exception | None = None
                for task in done:
                    try:
                        task.result()
                    except SearchError as error:
                        failure = failure or error
                if failure is not None:
                    raise failure
            elif pending:
                finished, pending = await asyncio.wait(
                    pending,
                    timeout=max(0, deadline - perf_counter()),
                )
                done.update(finished)
        except asyncio.CancelledError:
            await _cancel_tasks(task_map.values())
            raise
        if pending:
            await _cancel_tasks(pending)
        unique_results: dict[
            str,
            list[dict[str, str | int | float | bool | None]] | SearchError | None,
        ] = {
            cache_key: None if task in pending else task.result()
            for cache_key, task in task_map.items()
        }
        for outcome in unique_results.values():
            if isinstance(outcome, SearchError) and outcome.code in _RANGE_ERROR_CODES:
                raise outcome
        for widget in request.widgets:
            if widget.widget_id in results:
                continue
            compiled = compiled_by_widget.get(widget.widget_id)
            cache_key = cache_key_by_widget.get(widget.widget_id)
            if compiled is None or cache_key is None:
                results[widget.widget_id] = timeout_result(widget.widget_id)
                continue
            outcome = unique_results[cache_key]
            if outcome is None:
                results[widget.widget_id] = timeout_result(widget.widget_id)
                continue
            results[widget.widget_id] = as_result(widget.widget_id, compiled, outcome)
        return AggregateBatchSnapshot(
            request_id=request_id,
            source_id=self._source_id,
            resolved_time_range=resolved,
            results=tuple(results[widget.widget_id] for widget in request.widgets),
        )

    async def _run_aggregate(
        self,
        compiled: CompiledAggregation,
        resolved: ResolvedTimeRange,
        deadline: float,
        request_id: str,
    ) -> list[dict[str, str | int | float | bool | None]] | SearchError:
        try:
            spec = AggregateQuerySpec(
                query=compiled.query,
                start=resolved.start,
                end=resolved.end,
                limit=compiled.fetch_limit,
                timeout_seconds=self._aggregate_timeout_seconds,
                deadline=deadline,
                request_id=request_id,
                heavy=compiled.heavy,
            )
            rows = await self._singleflight.run(
                OperationKey.from_spec(self._operation_scope, spec),
                lambda producer_deadline: self._produce_aggregate(
                    replace(spec, deadline=producer_deadline, request_id=None)
                ),
                producer_timeout_seconds=self._aggregate_overall_timeout_seconds,
                subscriber_deadline=deadline,
            )
            validate_budgeted_rows(compiled, rows)
            return rows
        except SearchError as error:
            if error.code in _RANGE_ERROR_CODES:
                raise
            return error
        except TimeoutError:
            return SearchError(
                "AGGREGATION_TIMEOUT",
                "Aggregation exceeded the overall batch timeout",
                True,
            )

    async def _produce_aggregate(
        self, spec: AggregateQuerySpec
    ) -> list[dict[str, str | int | float | bool | None]]:
        if spec.heavy:
            if spec.deadline is None:
                raise RuntimeError("heavy producer requires a deadline")
            async with self._heavy_admission.reserve(spec.deadline):
                return await self._query_aggregate(spec)
        return await self._query_aggregate(spec)

    async def _query_aggregate(
        self, spec: AggregateQuerySpec
    ) -> list[dict[str, str | int | float | bool | None]]:
        if self._aggregate_batch_capacity is None:
            return await self._aggregate_client.query_aggregate(spec)
        async with self._aggregate_batch_capacity:
            return await self._aggregate_client.query_aggregate(spec)


def _resolve_range(
    requested: RelativeTimeRange | AbsoluteTimeRange,
    now: datetime,
    max_range_seconds: float = 345600,
) -> ResolvedTimeRange:
    try:
        if isinstance(requested, RelativeTimeRange):
            end = now - requested.until
            resolved = ResolvedTimeRange(start=end - requested.duration, end=end)
        elif isinstance(requested, AbsoluteTimeRange):
            resolved = ResolvedTimeRange(start=requested.start, end=requested.end)
        else:
            raise TimeRangeValidationError(
                "QUERY_RANGE_INVALID", "Query time range is invalid"
            )
        validate_time_range(
            resolved.start,
            resolved.end,
            max_range_seconds,
        )
        return resolved
    except TimeRangeValidationError as error:
        raise SearchError(error.code, str(error), False) from None
    except OverflowError, TypeError, ValueError:
        raise SearchError(
            "QUERY_RANGE_INVALID", "Query time range is invalid"
        ) from None


def _validate_resolved_range(
    resolved: ResolvedTimeRange,
    max_range_seconds: float,
) -> None:
    """Raise the public range error for an already materialized interval."""
    try:
        validate_time_range(resolved.start, resolved.end, max_range_seconds)
    except TimeRangeValidationError as error:
        raise SearchError(error.code, str(error), False) from None


def _select_step(duration: timedelta) -> str:
    minimum_seconds = duration.total_seconds() / 300
    steps = (1, 5, 10, 30, 60, 300, 900, 1800, 3600)
    seconds = next((step for step in steps if step >= minimum_seconds), steps[-1])
    return f"{seconds}s"


def _require_logs(
    result: list[LogEvent] | SearchError,
) -> list[LogEvent]:
    if isinstance(result, SearchError):
        raise result
    return result


def _resolve_hits(
    result: HitsSeries | SearchError,
) -> tuple[HitsSeries, tuple[SearchWarning, ...]]:
    if not isinstance(result, SearchError):
        return result, ()
    if result.code in _RANGE_ERROR_CODES:
        raise result
    warning = SearchWarning(result.code, str(result), result.retryable)
    return HitsSeries(timestamps=(), values=(), total=0), (warning,)


async def _capture[T](
    operation: Awaitable[T],
    timer: Callable[[], float],
) -> tuple[T | SearchError, int]:
    started = timer()
    try:
        result: T | SearchError = await operation
    except SearchError as error:
        result = error
    return result, _elapsed_ms(started, timer())


async def _gather_search_parts[T, U](
    logs_operation: Awaitable[T],
    hits_operation: Awaitable[U],
    timer: Callable[[], float],
) -> tuple[tuple[T | SearchError, int], tuple[U | SearchError, int]]:
    """Run logs and hits together while failing fast on range rejection."""
    tasks = (
        asyncio.create_task(_capture_range_fail_fast(logs_operation, timer)),
        asyncio.create_task(_capture_range_fail_fast(hits_operation, timer)),
    )
    try:
        done, pending = await asyncio.wait(
            tasks,
            return_when=asyncio.FIRST_EXCEPTION,
        )
        failure = next(
            (
                task
                for task in done
                if not task.cancelled() and task.exception() is not None
            ),
            None,
        )
        if failure is not None:
            await _cancel_tasks(pending)
            for task in done:
                if task is not failure and not task.cancelled():
                    task.exception()
            failure.result()
        results = await asyncio.gather(*tasks)
        return results[0], results[1]
    except BaseException:
        await _cancel_tasks(task for task in tasks if not task.done())
        raise


async def _capture_range_fail_fast[T](
    operation: Awaitable[T],
    timer: Callable[[], float],
) -> tuple[T | SearchError, int]:
    started = timer()
    try:
        result: T | SearchError = await operation
    except SearchError as error:
        if error.code in _RANGE_ERROR_CODES:
            raise
        result = error
    return result, _elapsed_ms(started, timer())


async def _cancel_tasks(tasks: Iterable[asyncio.Task[object]]) -> None:
    pending_tasks = tuple(tasks)
    for task in pending_tasks:
        task.cancel()
    await asyncio.gather(*pending_tasks, return_exceptions=True)


def _elapsed_ms(started: float, finished: float) -> int:
    return max(0, round((finished - started) * 1000))


def _search_log_context(query: str) -> dict[str, str | int]:
    return {
        "query_hash": sha256(query.encode()).hexdigest()[:16],
        "query_length": len(query),
    }


_RANGE_ERROR_CODES = {"QUERY_RANGE_INVALID", "QUERY_RANGE_EXCEEDED"}


def _range_seconds(resolved: ResolvedTimeRange) -> float:
    return (resolved.end - resolved.start).total_seconds()


def _public_seconds(value: float) -> float | int:
    return int(value) if value.is_integer() else value
