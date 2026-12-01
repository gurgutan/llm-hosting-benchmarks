"""HTTP client for the VictoriaLogs query interface."""

import asyncio
import json
import logging
import math
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from time import perf_counter

import httpx

from modules.core.deadline_context import deadline_expired
from modules.core.observability import (
    adjust_queue,
    finish_upstream,
    observe_cancellation,
    observe_operation,
    observe_parsed,
    observe_queue_wait,
    observe_rejected,
    start_upstream,
)
from modules.core.types import JsonScalar
from modules.search.contracts import (
    AggregateQuerySpec,
    FieldSpec,
    FieldValue,
    FieldValueSpec,
    HitsSeries,
    HitsSpec,
    LogEvent,
    QuerySpec,
    StreamsSpec,
)
from modules.search.streams import STREAM_LIMIT, StreamSummary
from modules.search.time_range import TimeRangeValidationError, validate_time_range
from modules.search.victorialogs.errors import VictoriaLogsError
from modules.search.victorialogs.parsers import parse_stream_rows
from modules.search.victorialogs.time_filter import constrain_hits_query

logger = logging.getLogger(__name__)


class VictoriaLogsClient:
    """Hide the VictoriaLogs transport contract behind typed operations."""

    def __init__(
        self,
        client: httpx.AsyncClient,
        account_id: str | None = None,
        project_id: str | None = None,
        max_response_bytes: int = 8 * 1024 * 1024,
        aggregate_max_response_bytes: int = 256 * 1024,
        max_concurrent: int | None = 4,
        max_queued: int | None = 8,
        source_id: str = "victorialogs",
        max_query_range_seconds: float = 345600,
    ) -> None:
        self._client = client
        self._account_id = account_id
        self._project_id = project_id
        self._max_response_bytes = max_response_bytes
        self._aggregate_max_response_bytes = aggregate_max_response_bytes
        if not math.isfinite(max_query_range_seconds) or max_query_range_seconds <= 0:
            raise ValueError("max_query_range_seconds must be positive and finite")
        self._max_query_range_seconds = max_query_range_seconds
        if (max_concurrent is None) != (max_queued is None):
            raise ValueError(
                "max_concurrent and max_queued must both be None or positive"
            )
        if max_concurrent is not None and max_concurrent <= 0:
            raise ValueError("max_concurrent must be positive")
        if max_queued is not None and max_queued <= 0:
            raise ValueError("max_queued must be positive")
        self._capacity = (
            asyncio.Semaphore(max_concurrent) if max_concurrent is not None else None
        )
        self._max_queued = max_queued
        self._max_concurrent = max_concurrent
        self._heavy_inflight = 0
        self._source_id = source_id
        self._waiting = 0

    async def query_logs(self, spec: QuerySpec) -> list[LogEvent]:
        """Execute one bounded query and parse its JSON Lines response."""
        return await self._with_capacity(
            "query",
            lambda: self._query_logs(spec),
            deadline=spec.deadline,
            request_id=spec.request_id,
            start=spec.start,
            end=spec.end,
        )

    async def _query_logs(self, spec: QuerySpec) -> list[LogEvent]:
        try:
            return await self._read_logs(spec)
        except httpx.RequestError as error:
            raise _request_error(error) from None

    async def _read_logs(self, spec: QuerySpec) -> list[LogEvent]:
        events: list[LogEvent] = []
        size = 0
        _validate_spec_range(spec.start, spec.end, self._max_query_range_seconds)
        timeout = self._request_timeout(spec.timeout_seconds, spec.deadline)
        data = _query_data(spec, timeout)
        data["timeout"] = _format_timeout(timeout)
        _validate_transport_form(data, self._max_query_range_seconds)
        async with self._client.stream(
            "POST",
            "/select/logsql/query",
            data=data,
            headers=self._tenant_headers(),
            timeout=timeout,
        ) as response:
            await _ensure_success(
                response,
                self._max_response_bytes,
                self._max_query_range_seconds,
            )
            async for line in response.aiter_lines():
                if not line:
                    continue
                size += len(line.encode()) + 1
                if size > self._max_response_bytes:
                    raise _response_too_large()
                events.append(_parse_log_event(line))
                if len(events) >= spec.limit:
                    break
        observe_parsed("query", len(events), size)
        self._log_parsed("query", len(events), size)
        return events

    async def query_hits(self, spec: HitsSpec) -> HitsSeries:
        """Execute one hits query and return a single aggregate series."""
        return await self._with_capacity(
            "hits",
            lambda: self._query_hits(spec),
            deadline=spec.deadline,
            request_id=spec.request_id,
            start=spec.start,
            end=spec.end,
        )

    async def _query_hits(self, spec: HitsSpec) -> HitsSeries:
        _validate_spec_range(spec.start, spec.end, self._max_query_range_seconds)
        payload = await self._post_json(
            "hits",
            "/select/logsql/hits",
            _hits_data(
                spec, self._request_timeout(spec.timeout_seconds, spec.deadline)
            ),
            timeout_seconds=spec.timeout_seconds,
            deadline=spec.deadline,
        )
        try:
            return _aggregate_hits(payload)
        except (TypeError, ValueError) as error:
            raise _protocol_error("hits") from error

    async def query_fields(self, spec: FieldSpec) -> tuple[str, ...]:
        """Return bounded field names for explicit autocomplete requests."""
        return await self._with_capacity(
            "fields",
            lambda: self._query_fields(spec),
            deadline=spec.deadline,
            request_id=spec.request_id,
            start=spec.start,
            end=spec.end,
        )

    async def query_field_values(self, spec: FieldValueSpec) -> tuple[FieldValue, ...]:
        """Return bounded values for one explicitly selected field."""
        return await self._with_capacity(
            "field_values",
            lambda: self._query_field_values(spec),
            deadline=spec.deadline,
            request_id=spec.request_id,
            start=spec.start,
            end=spec.end,
        )

    async def _query_fields(self, spec: FieldSpec) -> tuple[str, ...]:
        _validate_spec_range(spec.start, spec.end, self._max_query_range_seconds)
        payload = await self._post_json(
            "fields",
            "/select/logsql/field_names",
            _field_data(
                spec, self._request_timeout(spec.timeout_seconds, spec.deadline)
            ),
            timeout_seconds=spec.timeout_seconds,
            deadline=spec.deadline,
        )
        try:
            return _parse_fields(payload, spec.limit)
        except (TypeError, ValueError) as error:
            raise _protocol_error("field names") from error

    async def _query_field_values(self, spec: FieldValueSpec) -> tuple[FieldValue, ...]:
        _validate_spec_range(spec.start, spec.end, self._max_query_range_seconds)
        payload = await self._post_json(
            "field_values",
            "/select/logsql/field_values",
            _field_value_data(
                spec, self._request_timeout(spec.timeout_seconds, spec.deadline)
            ),
            timeout_seconds=spec.timeout_seconds,
            deadline=spec.deadline,
        )
        try:
            return _parse_field_values(payload, spec.limit)
        except (TypeError, ValueError) as error:
            raise _protocol_error("field values") from error

    async def query_aggregate(
        self, spec: AggregateQuerySpec
    ) -> list[dict[str, JsonScalar]]:
        """Execute one bounded aggregate query over the JSON Lines endpoint."""
        return await self._with_capacity(
            "aggregate",
            lambda: self._query_aggregate(spec),
            deadline=spec.deadline,
            request_id=spec.request_id,
            start=spec.start,
            end=spec.end,
            heavy=spec.heavy,
        )

    async def _query_aggregate(
        self, spec: AggregateQuerySpec
    ) -> list[dict[str, JsonScalar]]:
        _validate_spec_range(spec.start, spec.end, self._max_query_range_seconds)
        try:
            return await self._read_rows(
                _aggregate_data(
                    spec, self._request_timeout(spec.timeout_seconds, spec.deadline)
                ),
                spec.limit,
                self._aggregate_max_response_bytes,
                "aggregate",
                timeout_seconds=spec.timeout_seconds,
                deadline=spec.deadline,
            )
        except httpx.RequestError as error:
            raise _request_error(error) from None

    async def query_streams(
        self, spec: StreamsSpec | float
    ) -> tuple[StreamSummary, ...]:
        """Discover bounded native ID-label pairs over a rolling interval."""
        limit = STREAM_LIMIT + 1
        data = {
            "query": f"* | uniq by (_stream_id, _stream) limit {limit}",
            "limit": str(limit),
        }
        if isinstance(spec, StreamsSpec):
            _validate_spec_range(
                spec.start,
                spec.end,
                self._max_query_range_seconds,
            )
            data |= {
                "start": _format_time(spec.start),
                "end": _format_time(spec.end),
                "timeout": _format_timeout(spec.timeout_seconds),
            }
            timeout_seconds = spec.timeout_seconds
            deadline = spec.deadline
            request_id = spec.request_id
            start, end = spec.start, spec.end
        else:
            # Keep the direct adapter seam bounded for existing catalogue tools.
            timeout_seconds = float(spec)
            end = datetime.now(UTC)
            start = end - timedelta(seconds=self._max_query_range_seconds)
            data |= {
                "start": _format_time(start),
                "end": _format_time(end),
                "timeout": _format_timeout(timeout_seconds),
            }
            deadline = None
            request_id = None
        try:
            rows = await self._with_capacity(
                "streams",
                lambda: self._read_rows(
                    data,
                    limit,
                    self._max_response_bytes,
                    "streams",
                    timeout_seconds=timeout_seconds,
                    deadline=deadline,
                    start=start,
                    end=end,
                ),
                deadline=deadline,
                request_id=request_id,
                start=start,
                end=end,
            )
        except httpx.RequestError as error:
            raise _request_error(error) from None
        return parse_stream_rows(rows)

    async def _post_json(
        self,
        kind: str,
        path: str,
        data: dict[str, str],
        *,
        timeout_seconds: float,
        deadline: float | None,
    ) -> object:
        try:
            return await self._read_json(
                kind,
                path,
                data,
                timeout_seconds=timeout_seconds,
                deadline=deadline,
            )
        except httpx.RequestError as error:
            raise _request_error(error) from None

    async def _read_json(
        self,
        kind: str,
        path: str,
        data: dict[str, str],
        *,
        timeout_seconds: float,
        deadline: float | None,
    ) -> object:
        content = bytearray()
        timeout = self._request_timeout(timeout_seconds, deadline)
        data["timeout"] = _format_timeout(timeout)
        _validate_transport_form(data, self._max_query_range_seconds)
        async with self._client.stream(
            "POST",
            path,
            data=data,
            headers=self._tenant_headers(),
            timeout=timeout,
        ) as response:
            await _ensure_success(
                response,
                self._max_response_bytes,
                self._max_query_range_seconds,
            )
            async for chunk in response.aiter_bytes():
                content.extend(chunk)
                if len(content) > self._max_response_bytes:
                    raise _response_too_large()
        observe_parsed(kind, 0, len(content))
        self._log_parsed(kind, 0, len(content))
        try:
            return json.loads(content)
        except json.JSONDecodeError as error:
            raise _protocol_error(path.rsplit("/", maxsplit=1)[-1]) from error

    async def _with_capacity[T](
        self,
        kind: str,
        operation: Callable[[], Awaitable[T]],
        *,
        deadline: float | None = None,
        request_id: str | None = None,
        start: datetime | None = None,
        end: datetime | None = None,
        heavy: bool = False,
    ) -> T:
        started = perf_counter()
        status = "success"
        try:
            return await self._admit_operation(
                kind,
                operation,
                deadline=deadline,
                request_id=request_id,
                start=start,
                end=end,
                heavy=heavy,
            )
        except asyncio.CancelledError:
            status = "deadline" if deadline_expired() else "cancelled"
            raise
        except TimeoutError:
            status = "deadline"
            raise
        except VictoriaLogsError as error:
            status = error.code.lower()
            raise
        except Exception:
            status = "internal_error"
            raise
        finally:
            observe_operation(kind, status, started)

    async def _admit_operation[T](
        self,
        kind: str,
        operation: Callable[[], Awaitable[T]],
        *,
        deadline: float | None,
        request_id: str | None,
        start: datetime | None,
        end: datetime | None,
        heavy: bool,
    ) -> T:
        queue_started = perf_counter()
        if not heavy or self._capacity is None:
            return await self._with_shared_capacity(
                kind,
                operation,
                deadline=deadline,
                request_id=request_id,
                start=start,
                end=end,
            )
        concurrent = self._max_concurrent
        queued = self._max_queued
        if concurrent is None or queued is None:
            raise RuntimeError("bounded concurrency requires finite limits")
        if concurrent == 1:
            observe_rejected(kind, "aggregation_capacity_unavailable")
            observe_queue_wait(kind, "heavy_capacity", queue_started)
            raise VictoriaLogsError(
                "AGGREGATION_CAPACITY_UNAVAILABLE",
                "Heavy aggregation requires at least two transport slots to "
                "reserve capacity for event pages.",
            )
        if self._heavy_inflight >= concurrent - 1 or (
            self._capacity.locked() and self._waiting >= queued - 1
        ):
            observe_rejected(kind, "aggregation_busy")
            observe_queue_wait(kind, "heavy_capacity", queue_started)
            raise VictoriaLogsError(
                "AGGREGATION_BUSY",
                "Heavy aggregation transport budget is occupied. Retry later.",
                True,
            )
        self._heavy_inflight += 1
        try:
            return await self._with_shared_capacity(
                kind,
                operation,
                deadline=deadline,
                request_id=request_id,
                start=start,
                end=end,
            )
        finally:
            self._heavy_inflight -= 1

    async def _with_shared_capacity[T](
        self,
        kind: str,
        operation: Callable[[], Awaitable[T]],
        *,
        deadline: float | None = None,
        request_id: str | None = None,
        start: datetime | None = None,
        end: datetime | None = None,
    ) -> T:
        queue_started = perf_counter()
        if self._capacity is None:
            observe_queue_wait(kind, "disabled", queue_started)
            return await self._run_operation(
                kind,
                operation,
                0,
                request_id=request_id,
                start=start,
                end=end,
            )
        max_queued = self._max_queued
        if max_queued is None:
            raise RuntimeError("bounded concurrency requires a queue limit")
        if self._capacity.locked() and self._waiting >= max_queued:
            observe_rejected(kind, "queue_full")
            observe_queue_wait(kind, "queue_full", queue_started)
            self._log_queue_outcome(
                kind,
                "queue_full",
                queue_started,
                request_id=request_id,
                start=start,
                end=end,
            )
            raise VictoriaLogsError(
                "UPSTREAM_QUEUE_FULL",
                "VictoriaLogs request queue is full",
                True,
            )
        self._waiting += 1
        adjust_queue(1)
        acquired = False
        queue_outcome = "acquired"
        try:
            try:
                remaining = self._remaining(deadline)
                if remaining is None:
                    await self._capacity.acquire()
                else:
                    async with asyncio.timeout(remaining):
                        await self._capacity.acquire()
                acquired = True
            except TimeoutError:
                queue_outcome = "deadline"
                observe_rejected(kind, "deadline_queue")
                self._log_queue_outcome(
                    kind,
                    "deadline_queue",
                    queue_started,
                    request_id=request_id,
                    start=start,
                    end=end,
                )
                raise
            except asyncio.CancelledError:
                queue_outcome = "deadline" if deadline_expired() else "cancelled"
                category = (
                    "deadline_queue" if queue_outcome == "deadline" else "cancelled"
                )
                observe_cancellation(kind)
                observe_rejected(kind, category)
                self._log_queue_outcome(
                    kind,
                    category,
                    queue_started,
                    request_id=request_id,
                    start=start,
                    end=end,
                )
                raise
        finally:
            self._waiting -= 1
            adjust_queue(-1)
            observe_queue_wait(kind, queue_outcome, queue_started)
        if not acquired:
            raise TimeoutError
        queue_wait_ms = _duration_ms(queue_started)
        try:
            return await self._run_operation(
                kind,
                operation,
                queue_wait_ms,
                request_id=request_id,
                start=start,
                end=end,
            )
        finally:
            self._capacity.release()

    async def _run_operation[T](
        self,
        kind: str,
        operation: Callable[[], Awaitable[T]],
        queue_wait_ms: int,
        *,
        request_id: str | None,
        start: datetime | None,
        end: datetime | None,
    ) -> T:
        started = start_upstream(kind)
        status = "success"
        try:
            return await operation()
        except asyncio.CancelledError:
            status = "deadline" if deadline_expired() else "cancelled"
            observe_cancellation(kind)
            raise
        except TimeoutError:
            status = "deadline"
            raise
        except VictoriaLogsError as error:
            status = error.code.lower()
            raise
        except Exception:
            status = "internal_error"
            raise
        finally:
            finish_upstream(kind, status, started)
            self._log_upstream_outcome(
                kind,
                status,
                queue_wait_ms,
                started,
                request_id=request_id,
                start=start,
                end=end,
            )

    def _log_queue_outcome(
        self,
        kind: str,
        status: str,
        started: float,
        *,
        request_id: str | None,
        start: datetime | None,
        end: datetime | None,
    ) -> None:
        """Record a bounded operation rejected before upstream execution."""
        self._log_upstream_outcome(
            kind,
            status,
            _duration_ms(started),
            None,
            request_id=request_id,
            start=start,
            end=end,
        )

    def _log_upstream_outcome(
        self,
        kind: str,
        status: str,
        queue_wait_ms: int,
        started: float | None,
        *,
        request_id: str | None,
        start: datetime | None,
        end: datetime | None,
    ) -> None:
        """Write bounded upstream diagnostics without query or event data."""
        logger.info(
            "upstream_completed",
            extra={
                "source_id": self._source_id,
                "endpoint_kind": kind,
                "status": status,
                "category": status,
                "request_id": request_id,
                "endpoint": _endpoint_for(kind),
                "range_seconds": _range_seconds(start, end),
                "queue_wait_ms": queue_wait_ms,
                "upstream_ms": _duration_ms(started) if started is not None else 0,
            },
        )

    def _remaining(self, deadline: float | None) -> float | None:
        """Return remaining monotonic time for queue admission."""
        if deadline is None:
            return None
        remaining = deadline - perf_counter()
        if not math.isfinite(remaining) or remaining <= 0:
            return 0
        return remaining

    def _request_timeout(self, base: float, deadline: float | None) -> float:
        """Bound HTTP timeout by the remaining execution deadline."""
        if not math.isfinite(base) or base <= 0:
            raise ValueError("upstream timeout must be positive and finite")
        remaining = self._remaining(deadline)
        if remaining is None:
            return base
        if remaining <= 1e-9:
            raise TimeoutError
        return min(base, remaining)

    def _tenant_headers(self) -> dict[str, str]:
        headers: dict[str, str] = {}
        if self._account_id:
            headers["AccountID"] = self._account_id
        if self._project_id:
            headers["ProjectID"] = self._project_id
        return headers

    def _log_parsed(self, kind: str, result_count: int, response_bytes: int) -> None:
        logger.info(
            "upstream_response_parsed",
            extra={
                "source_id": self._source_id,
                "endpoint_kind": kind,
                "result_count": result_count,
                "response_bytes": response_bytes,
            },
        )

    async def _read_rows(
        self,
        data: dict[str, str],
        limit: int | None,
        max_bytes: int,
        kind: str,
        *,
        timeout_seconds: float,
        deadline: float | None,
        start: datetime | None = None,
        end: datetime | None = None,
    ) -> list[dict[str, JsonScalar]]:
        rows: list[dict[str, JsonScalar]] = []
        size = 0
        if start is not None and end is not None:
            _validate_spec_range(start, end, self._max_query_range_seconds)
        timeout = self._request_timeout(timeout_seconds, deadline)
        _validate_transport_form(data, self._max_query_range_seconds)
        data["timeout"] = _format_timeout(timeout)
        async with self._client.stream(
            "POST",
            "/select/logsql/query",
            data=data,
            headers=self._tenant_headers(),
            timeout=timeout,
        ) as response:
            await _ensure_success(
                response,
                max_bytes,
                self._max_query_range_seconds,
            )
            async for line in response.aiter_lines():
                if not line:
                    continue
                size += len(line.encode()) + 1
                if size > max_bytes:
                    raise _response_too_large()
                rows.append(_parse_aggregate_row(line))
                if limit is not None and len(rows) >= limit:
                    break
        observe_parsed(kind, len(rows), size)
        self._log_parsed(kind, len(rows), size)
        return rows


def _query_data(
    spec: QuerySpec, timeout_seconds: float | None = None
) -> dict[str, str]:
    query = spec.query
    if spec.sort_field is not None:
        field = json.dumps(spec.sort_field)
        direction = "desc" if spec.sort_direction == "descending" else "asc"
        query = f"{query} | sort by ({field} {direction}) offset {spec.offset} limit {spec.limit}"
    return {
        "query": query,
        "start": _format_time(spec.start),
        "end": _format_time(spec.end),
        "limit": str(spec.limit),
        "timeout": _format_timeout(
            spec.timeout_seconds if timeout_seconds is None else timeout_seconds
        ),
    }


def _aggregate_data(
    spec: AggregateQuerySpec, timeout_seconds: float | None = None
) -> dict[str, str]:
    data = {
        "query": spec.query,
        "start": _format_time(spec.start),
        "end": _format_time(spec.end),
        "timeout": _format_timeout(
            spec.timeout_seconds if timeout_seconds is None else timeout_seconds
        ),
    }
    if spec.limit is not None:
        data["limit"] = str(spec.limit)
    return data


def _parse_log_event(line: str) -> LogEvent:
    try:
        fields = json.loads(line)
    except json.JSONDecodeError as error:
        raise VictoriaLogsError(
            "UPSTREAM_PROTOCOL_ERROR",
            "VictoriaLogs returned invalid JSON Lines",
        ) from error
    if not isinstance(fields, dict):
        raise VictoriaLogsError(
            "UPSTREAM_PROTOCOL_ERROR",
            "VictoriaLogs returned an invalid log event",
        )
    return LogEvent(fields=fields)


def _parse_aggregate_row(line: str) -> dict[str, JsonScalar]:
    try:
        row = json.loads(line)
    except json.JSONDecodeError as error:
        raise VictoriaLogsError(
            "UPSTREAM_PROTOCOL_ERROR",
            "VictoriaLogs returned invalid JSON Lines",
        ) from error
    if not isinstance(row, dict):
        raise VictoriaLogsError(
            "UPSTREAM_PROTOCOL_ERROR",
            "VictoriaLogs returned an invalid aggregate row",
        )
    return row


def _hits_data(spec: HitsSpec, timeout_seconds: float | None = None) -> dict[str, str]:
    return {
        "query": constrain_hits_query(
            spec.query, _format_time(spec.start), _format_time(spec.end)
        ),
        "start": _format_time(spec.start),
        "end": _format_time(spec.end),
        "step": spec.step,
        "timeout": _format_timeout(
            spec.timeout_seconds if timeout_seconds is None else timeout_seconds
        ),
    }


def _field_data(
    spec: FieldSpec, timeout_seconds: float | None = None
) -> dict[str, str]:
    return {
        "query": spec.query,
        "start": _format_time(spec.start),
        "end": _format_time(spec.end),
        "limit": str(spec.limit),
        "timeout": _format_timeout(
            spec.timeout_seconds if timeout_seconds is None else timeout_seconds
        ),
    }


def _field_value_data(
    spec: FieldValueSpec, timeout_seconds: float | None = None
) -> dict[str, str]:
    return {
        "query": spec.query,
        "start": _format_time(spec.start),
        "end": _format_time(spec.end),
        "field": spec.field,
        "limit": str(spec.limit),
        "timeout": _format_timeout(
            spec.timeout_seconds if timeout_seconds is None else timeout_seconds
        ),
    }


def _parse_fields(payload: object, limit: int) -> tuple[str, ...]:
    if not isinstance(payload, dict) or not isinstance(payload.get("values"), list):
        raise TypeError("VictoriaLogs field response has an invalid shape")
    names: list[str] = []
    for item in payload["values"][:limit]:
        if not isinstance(item, dict) or not isinstance(item.get("value"), str):
            raise TypeError("VictoriaLogs field item has an invalid shape")
        names.append(item["value"])
    return tuple(names)


def _parse_field_values(payload: object, limit: int) -> tuple[FieldValue, ...]:
    if not isinstance(payload, dict) or not isinstance(payload.get("values"), list):
        raise TypeError("VictoriaLogs field-value response has an invalid shape")
    values: list[FieldValue] = []
    for item in payload["values"][:limit]:
        if not isinstance(item, dict) or not isinstance(item.get("value"), str):
            raise TypeError("VictoriaLogs field-value item has an invalid shape")
        hits = item.get("hits")
        if not isinstance(hits, int) or isinstance(hits, bool) or hits < 0:
            raise TypeError("VictoriaLogs field-value hits has an invalid shape")
        values.append(FieldValue(item["value"], hits))
    return tuple(values)


def _aggregate_hits(payload: object) -> HitsSeries:
    if not isinstance(payload, dict) or not isinstance(payload.get("hits"), list):
        raise TypeError("VictoriaLogs hits response has an invalid shape")
    buckets: dict[datetime, int] = {}
    total = 0
    for item in payload["hits"]:
        timestamps, values, item_total = _parse_hit_group(item)
        total += item_total
        for timestamp, value in zip(timestamps, values, strict=True):
            buckets[timestamp] = buckets.get(timestamp, 0) + value
    ordered = sorted(buckets.items())
    return HitsSeries(
        timestamps=tuple(timestamp for timestamp, _ in ordered),
        values=tuple(value for _, value in ordered),
        total=total,
    )


def _parse_hit_group(item: object) -> tuple[list[datetime], list[int], int]:
    if not isinstance(item, dict):
        raise TypeError("VictoriaLogs hit group must be an object")
    raw_timestamps = item.get("timestamps")
    raw_values = item.get("values")
    raw_total = item.get("total")
    if not isinstance(raw_timestamps, list) or not isinstance(raw_values, list):
        raise TypeError("VictoriaLogs hit group arrays are missing")
    if len(raw_timestamps) != len(raw_values):
        raise ValueError("VictoriaLogs hit group arrays differ in length")
    timestamps = [_parse_time(value) for value in raw_timestamps]
    values = [_parse_count(value) for value in raw_values]
    return timestamps, values, _parse_count(raw_total)


def _parse_time(value: object) -> datetime:
    if not isinstance(value, str):
        raise TypeError("VictoriaLogs hit timestamp must be a string")
    return datetime.fromisoformat(value).astimezone(UTC)


def _parse_count(value: object) -> int:
    if not isinstance(value, int) or isinstance(value, bool):
        raise TypeError("VictoriaLogs hit count must be an integer")
    return value


def _format_time(value: datetime) -> str:
    if value.tzinfo is None or value.utcoffset() is None:
        raise TimeRangeValidationError(
            "QUERY_RANGE_INVALID",
            "Query time range must use timezone-aware values",
        )
    return value.astimezone(UTC).isoformat().replace("+00:00", "Z")


def _format_timeout(value: float) -> str:
    """Render a finite positive timeout accepted by VictoriaLogs."""
    if not math.isfinite(value) or value <= 0:
        raise ValueError("timeout must be positive and finite")
    # Keep the value below the remaining deadline and avoid exponent syntax.
    rounded_down = math.floor(value * 1_000_000_000) / 1_000_000_000
    if rounded_down <= 0:
        raise ValueError("timeout is below transport precision")
    rendered = f"{rounded_down:.9f}".rstrip("0").rstrip(".")
    return f"{rendered}s"


def _range_seconds(start: datetime | None, end: datetime | None) -> float | None:
    if start is None or end is None:
        return None
    try:
        value = (end - start).total_seconds()
    except OverflowError, TypeError, ValueError:
        return None
    return value if math.isfinite(value) else None


def _endpoint_for(kind: str) -> str:
    return {
        "query": "/select/logsql/query",
        "hits": "/select/logsql/hits",
        "fields": "/select/logsql/field_names",
        "field_values": "/select/logsql/field_values",
        "aggregate": "/select/logsql/query",
        "streams": "/select/logsql/query",
    }.get(kind, "unknown")


def _duration_ms(started: float) -> int:
    return max(0, round((perf_counter() - started) * 1000))


def _response_too_large() -> VictoriaLogsError:
    return VictoriaLogsError(
        "UPSTREAM_RESPONSE_TOO_LARGE",
        "VictoriaLogs response exceeds the configured size limit",
    )


def _protocol_error(operation: str) -> VictoriaLogsError:
    return VictoriaLogsError(
        "UPSTREAM_PROTOCOL_ERROR",
        f"VictoriaLogs returned an invalid {operation} response",
    )


def _request_error(error: httpx.RequestError) -> VictoriaLogsError:
    if isinstance(error, httpx.TimeoutException):
        return VictoriaLogsError(
            "UPSTREAM_TIMEOUT",
            "VictoriaLogs did not answer within the allowed time",
            True,
        )
    return VictoriaLogsError(
        "UPSTREAM_CONNECTION_ERROR",
        "VictoriaLogs connection failed",
        True,
    )


async def _ensure_success(
    response: httpx.Response,
    max_error_bytes: int,
    max_query_range_seconds: float,
) -> None:
    if response.is_success:
        return
    body = await _read_error_body(response, min(max_error_bytes, 64 * 1024))
    code, message, retryable = _status_error(
        response.status_code,
        body,
        max_query_range_seconds,
    )
    raise VictoriaLogsError(code, message, retryable)


async def _read_error_body(response: httpx.Response, max_bytes: int) -> bytes:
    """Read only a bounded error prefix for safe range classification."""
    content = bytearray()
    async for chunk in response.aiter_bytes():
        remaining = max_bytes - len(content)
        if remaining <= 0:
            break
        content.extend(chunk[:remaining])
        if len(content) >= max_bytes:
            break
    return bytes(content[:max_bytes])


def _status_error(
    status_code: int,
    body: bytes = b"",
    max_query_range_seconds: float = 345600,
) -> tuple[str, str, bool]:
    if status_code == 400 and _is_query_range_error(body):
        return (
            "QUERY_RANGE_EXCEEDED",
            (
                "VictoriaLogs rejected the time range; the VUI maximum is "
                f"{_format_seconds(max_query_range_seconds)} seconds"
            ),
            False,
        )
    if status_code == 400:
        return "INVALID_QUERY", "VictoriaLogs rejected the query", False
    if status_code in {401, 403}:
        return "UPSTREAM_AUTH_ERROR", "VictoriaLogs authentication failed", False
    if status_code == 429:
        return "UPSTREAM_OVERLOADED", "VictoriaLogs is overloaded", True
    if status_code >= 500:
        return "UPSTREAM_UNAVAILABLE", "VictoriaLogs is unavailable", True
    return "UPSTREAM_ERROR", "VictoriaLogs request failed", False


def _is_query_range_error(body: bytes) -> bool:
    """Recognize only the bounded VictoriaLogs range rejection wording."""
    normalized = body.lower()
    return b"too big time range" in normalized or b"too large time range" in normalized


def _format_seconds(value: float) -> str:
    return str(int(value)) if value.is_integer() else f"{value:g}"


def _validate_transport_form(data: dict[str, str], max_range_seconds: float) -> float:
    """Require both serialized boundaries immediately before an HTTP call."""
    raw_start = data.get("start")
    raw_end = data.get("end")
    if not isinstance(raw_start, str) or not isinstance(raw_end, str):
        raise VictoriaLogsError(
            "QUERY_RANGE_INVALID",
            "Query time range must include start and end",
            False,
        )
    try:
        start = datetime.fromisoformat(raw_start)
        end = datetime.fromisoformat(raw_end)
        return validate_time_range(start, end, max_range_seconds)
    except TimeRangeValidationError as error:
        raise VictoriaLogsError(error.code, str(error), False) from None
    except TypeError, ValueError, OverflowError:
        raise VictoriaLogsError(
            "QUERY_RANGE_INVALID", "Query time range is invalid", False
        ) from None


def _validate_spec_range(
    start: datetime,
    end: datetime,
    max_range_seconds: float,
) -> float:
    try:
        return validate_time_range(start, end, max_range_seconds)
    except TimeRangeValidationError as error:
        raise VictoriaLogsError(error.code, str(error), False) from None
