"""Contract, transport, and deadline checks for REQ-44."""

import asyncio
import logging
from datetime import UTC, datetime, timedelta
from time import perf_counter
from types import SimpleNamespace
from typing import cast
from urllib.parse import parse_qs

import httpx
import pytest
from lamb.rest.rest_view import RestView

from modules.search.aggregation.contracts import (
    AggregationRequest,
    AggregationSpec,
    MetricSpec,
)
from modules.search.contracts import (
    FieldSpec,
    FieldValue,
    FieldValueSpec,
    HitsSeries,
    HitsSpec,
    LogEvent,
    QuerySpec,
    RelativeTimeRange,
    SearchRequest,
    StreamsSpec,
)
from modules.search.errors import SearchError
from modules.search.request_validation import parse_search_body
from modules.search.schemas import ContextRequestInput, SearchRequestInput
from modules.search.service import (
    Search,
    VictoriaLogsAggregator,
    VictoriaLogsReader,
)
from modules.search.victorialogs.client import VictoriaLogsClient

START = datetime(2026, 1, 1, tzinfo=UTC)


class RecordingReader:
    """Record every operation without contacting a source."""

    def __init__(self) -> None:
        self.query_calls = 0
        self.hits_calls = 0
        self.streams_spec: StreamsSpec | None = None

    async def query_logs(self, spec: QuerySpec) -> list[LogEvent]:
        self.query_calls += 1
        return []

    async def query_hits(self, spec: HitsSpec) -> HitsSeries:
        self.hits_calls += 1
        return HitsSeries((), (), 0)

    async def query_fields(self, spec: FieldSpec) -> tuple[str, ...]:
        return ()

    async def query_field_values(self, spec: FieldValueSpec) -> tuple[FieldValue, ...]:
        return ()

    async def query_streams(self, spec: StreamsSpec):
        self.streams_spec = spec
        return ()


def _request(start: datetime, end: datetime) -> SearchRequest:
    from modules.search.contracts import AbsoluteTimeRange

    return SearchRequest("*", AbsoluteTimeRange(start, end), 10)


@pytest.mark.parametrize(
    ("start", "end", "code"),
    [
        (START, START, "QUERY_RANGE_INVALID"),
        (START + timedelta(hours=1), START, "QUERY_RANGE_INVALID"),
        (START, START + timedelta(hours=96, seconds=1), "QUERY_RANGE_EXCEEDED"),
    ],
)
def test_search_rejects_invalid_ranges_before_upstream(
    start: datetime, end: datetime, code: str
) -> None:
    """Reject malformed and excessive intervals without source calls."""
    async def run() -> None:
        reader = RecordingReader()
        search = Search(reader, max_range_seconds=96 * 3600)
        with pytest.raises(SearchError) as caught:
            await search.execute(_request(start, end))
        assert caught.value.code == code
        assert reader.query_calls == reader.hits_calls == 0

    asyncio.run(run())


def test_search_accepts_exact_configured_boundary_and_reuses_it() -> None:
    """Allow exactly the configured maximum and share the resolved interval."""
    async def run() -> None:
        reader = RecordingReader()
        search = Search(reader, max_range_seconds=96 * 3600, clock=lambda: START)
        snapshot = await search.execute(
            SearchRequest(
                "*",
                RelativeTimeRange(timedelta(hours=96)),
                10,
            )
        )
        assert snapshot.resolved_time_range.start == START - timedelta(hours=96)
        assert reader.query_calls == reader.hits_calls == 1

    asyncio.run(run())


@pytest.mark.parametrize(
    ("until", "expected_end"),
    [("2m", START + timedelta(hours=1, minutes=-2)), ("now", START + timedelta(hours=1))],
)
def test_precise_relative_range_resolves_both_offsets(
    until: str, expected_end: datetime
) -> None:
    """Resolve a historical relative window without moving its end to now."""
    request = SearchRequestInput.model_validate(
        {
            "query": "*",
            "time_range": {"type": "relative", "from": "5m", "until": until},
            "limit": 10,
        }
    ).to_domain()

    async def run() -> None:
        reader = RecordingReader()
        search = Search(reader, clock=lambda: START + timedelta(hours=1))
        snapshot = await search.execute(request)
        assert snapshot.resolved_time_range.start == START + timedelta(hours=1, minutes=-5)
        assert snapshot.resolved_time_range.end == expected_end

    asyncio.run(run())


def test_context_year_boundary_is_rejected_without_overflow() -> None:
    """Keep event-context arithmetic inside datetime bounds."""
    from modules.search.contracts import ContextRequest

    async def run() -> None:
        reader = RecordingReader()
        search = Search(reader)
        for event_time in (
            datetime.min.replace(tzinfo=UTC),
            datetime.max.replace(tzinfo=UTC),
        ):
            with pytest.raises(SearchError) as caught:
                await search.context(ContextRequest("*", event_time, 10))
            assert caught.value.code == "QUERY_RANGE_INVALID"

    asyncio.run(run())


@pytest.mark.parametrize(
    ("model", "body"),
    [
        (SearchRequestInput, {"query": "*"}),
        (
            SearchRequestInput,
            {"query": "*", "time_range": {"type": "relative", "duration": "0s"}},
        ),
        (
            SearchRequestInput,
            {
                "query": "*",
                "time_range": {"type": "relative", "from": "2m", "until": "5m"},
            },
        ),
        (ContextRequestInput, {"query": "*", "limit": 10}),
        (
            ContextRequestInput,
            {"query": "*", "event_time": "2026-01-01T00:00:00"},
        ),
    ],
)
def test_body_range_validation_uses_stable_error_code(model, body) -> None:
    """Map malformed range bodies to the public machine-readable code."""
    with pytest.raises(SearchError) as caught:
        parse_search_body(cast(RestView, SimpleNamespace(parsed_body=body)), model)
    assert caught.value.code == "QUERY_RANGE_INVALID"


@pytest.mark.parametrize("failing_part", ["logs", "hits"])
def test_range_failure_cancels_sibling_operation_immediately(
    failing_part: str,
) -> None:
    """Do not let a known range rejection wait behind another source call."""
    class FailingReader(RecordingReader):
        def __init__(self) -> None:
            super().__init__()
            self.cancelled: set[str] = set()

        async def query_logs(self, spec: QuerySpec) -> list[LogEvent]:
            if failing_part == "logs":
                raise SearchError("QUERY_RANGE_EXCEEDED", "range rejected")
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                self.cancelled.add("logs")
                raise
            return []

        async def query_hits(self, spec: HitsSpec) -> HitsSeries:
            if failing_part == "hits":
                raise SearchError("QUERY_RANGE_EXCEEDED", "range rejected")
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                self.cancelled.add("hits")
                raise
            return HitsSeries((), (), 0)

    async def run() -> None:
        reader = FailingReader()
        search = Search(reader)
        with pytest.raises(SearchError) as caught:
            await search.execute(_request(START, START + timedelta(seconds=1)))
        assert caught.value.code == "QUERY_RANGE_EXCEEDED"
        assert reader.cancelled == ({"hits"} if failing_part == "logs" else {"logs"})

    asyncio.run(run())


def test_streams_use_rolling_window_and_publish_incomplete_metadata() -> None:
    """Keep stream discovery bounded and explicit about catalogue completeness."""
    async def run() -> None:
        reader = RecordingReader()
        search = Search(
            reader,
            clock=lambda: START + timedelta(hours=97),
            max_range_seconds=96 * 3600,
        )
        snapshot = await search.streams()
        assert reader.streams_spec is not None
        assert reader.streams_spec.start == START + timedelta(hours=1)
        assert reader.streams_spec.end == START + timedelta(hours=97)
        assert snapshot.resolved_time_range.start == reader.streams_spec.start
        assert snapshot.resolved_time_range.end == reader.streams_spec.end
        assert snapshot.complete is False

    asyncio.run(run())


def test_transport_requires_both_serialized_boundaries(monkeypatch) -> None:
    """Catch a serializer dropping an end boundary before HTTP is issued."""
    import modules.search.victorialogs.client as client_module

    async def run() -> None:
        calls = 0

        def respond(_: httpx.Request) -> httpx.Response:
            nonlocal calls
            calls += 1
            return httpx.Response(200, content='{"_msg":"unexpected"}\n')

        async with httpx.AsyncClient(
            base_url="http://source", transport=httpx.MockTransport(respond)
        ) as source:
            adapter = VictoriaLogsClient(source)
            monkeypatch.setattr(
                client_module,
                "_query_data",
                lambda spec, timeout_seconds=None: {
                    "query": spec.query,
                    "start": spec.start.isoformat(),
                    "timeout": "8s",
                },
            )
            with pytest.raises(SearchError) as caught:
                await adapter.query_logs(
                    QuerySpec("*", START, START + timedelta(seconds=1), 1, 8)
                )
            assert caught.value.code == "QUERY_RANGE_INVALID"
            assert calls == 0

    asyncio.run(run())


def test_transport_normalizes_upstream_range_rejection() -> None:
    """Hide the VictoriaLogs response body while preserving range semantics."""
    async def run() -> None:
        async with httpx.AsyncClient(
            base_url="http://source",
            transport=httpx.MockTransport(
                lambda _: httpx.Response(
                    400, text="too big time range: private upstream details"
                )
            ),
        ) as source:
            adapter = VictoriaLogsClient(source)
            with pytest.raises(SearchError) as caught:
                await adapter.query_logs(
                    QuerySpec("*", START, START + timedelta(seconds=1), 1, 8)
                )
            assert caught.value.code == "QUERY_RANGE_EXCEEDED"
            assert caught.value.retryable is False
            assert "private upstream details" not in str(caught.value)

    asyncio.run(run())


def test_transport_bounds_http_timeout_by_remaining_deadline() -> None:
    """Send a finite timeout no larger than the remaining execution budget."""
    async def run() -> None:
        observed: dict[str, list[str]] = {}

        def respond(request: httpx.Request) -> httpx.Response:
            observed.update(parse_qs(request.content.decode()))
            return httpx.Response(200, content='{"_msg":"ok"}\n')

        async with httpx.AsyncClient(
            base_url="http://source", transport=httpx.MockTransport(respond)
        ) as source:
            adapter = VictoriaLogsClient(source)
            await adapter.query_logs(
                QuerySpec(
                    "*",
                    START,
                    START + timedelta(seconds=1),
                    1,
                    8,
                    deadline=perf_counter() + 0.25,
                )
            )
        timeout = observed["timeout"][0][:-1]
        assert "e" not in timeout.lower()
        assert 0 < float(timeout) <= 0.25

    asyncio.run(run())


def test_queue_deadline_releases_waiter_and_records_context(caplog) -> None:
    """Cancel a queued source call at its deadline without leaking capacity."""
    async def run() -> None:
        started = asyncio.Event()
        release = asyncio.Event()
        calls = 0

        async def respond(_: httpx.Request) -> httpx.Response:
            nonlocal calls
            calls += 1
            started.set()
            await release.wait()
            return httpx.Response(200, json={"hits": []})

        async with httpx.AsyncClient(
            base_url="http://source",
            transport=httpx.MockTransport(respond),
        ) as source:
            adapter = VictoriaLogsClient(source, max_concurrent=1, max_queued=2)
            first = asyncio.create_task(
                adapter.query_hits(
                    HitsSpec(
                        "*",
                        START,
                        START + timedelta(seconds=1),
                        "1s",
                        8,
                        request_id="first",
                    )
                )
            )
            await started.wait()
            queued = HitsSpec(
                "*",
                START,
                START + timedelta(seconds=1),
                "1s",
                8,
                deadline=perf_counter() + 0.01,
                request_id="queued",
            )
            with pytest.raises(TimeoutError):
                await adapter.query_hits(queued)
            assert calls == 1
            release.set()
            await first

        record = next(
            item
            for item in caplog.records
            if item.message == "upstream_completed" and item.request_id == "queued"
        )
        assert record.endpoint == "/select/logsql/hits"
        assert record.endpoint_kind == "hits"
        assert record.category == "deadline_queue"
        assert record.range_seconds == 1.0
        assert record.queue_wait_ms >= 0
        assert record.upstream_ms == 0

    caplog.set_level(logging.INFO, logger="modules.search.victorialogs.client")
    asyncio.run(run())


def test_stream_transport_is_bounded_and_marks_catalogue_incomplete() -> None:
    """Send a rolling stream window and expose its non-complete metadata."""
    async def run() -> None:
        observed: dict[str, list[str]] = {}
        stream_id = "0" * 48

        def respond(request: httpx.Request) -> httpx.Response:
            observed.update(parse_qs(request.content.decode()))
            return httpx.Response(
                200,
                content=(
                    '{"_stream_id":"'
                    + stream_id
                    + '","_stream":"{}"}\n'
                ),
            )

        async with httpx.AsyncClient(
            base_url="http://source", transport=httpx.MockTransport(respond)
        ) as source:
            adapter = VictoriaLogsClient(source)
            end = START + timedelta(hours=96)
            values = await adapter.query_streams(StreamsSpec(START, end, 8))
        assert values[0].id == stream_id
        assert observed["start"] == ["2026-01-01T00:00:00Z"]
        assert observed["end"] == ["2026-01-05T00:00:00Z"]

    asyncio.run(run())


def test_aggregate_deadline_releases_batch_semaphore() -> None:
    """Cancel a timed-out aggregate and allow the next batch to acquire capacity."""
    from modules.search.contracts import AggregateBatchRequest, AggregateQuerySpec

    class BlockingAggregate:
        def __init__(self) -> None:
            self.active = 0
            self.calls = 0

        async def query_aggregate(
            self, spec: AggregateQuerySpec
        ) -> list[dict[str, int]]:
            self.active += 1
            self.calls += 1
            try:
                if self.calls == 1:
                    await asyncio.Event().wait()
                return [{"metric_0": 1}]
            finally:
                self.active -= 1

    async def run() -> None:
        adapter = BlockingAggregate()
        search = Search(
            cast(VictoriaLogsReader, adapter),
            aggregate_client=cast(VictoriaLogsAggregator, adapter),
            clock=lambda: START,
            aggregate_overall_timeout_seconds=0.01,
            max_concurrent_aggregates=1,
        )
        widget = AggregationRequest(
            "count",
            "",
            AggregationSpec(
                groupings=(),
                metrics=(MetricSpec("metric_0", "count", None, None),),
                sort=(),
                row_limit=None,
            ),
        )
        request = AggregateBatchRequest(
            "*",
            RelativeTimeRange(timedelta(seconds=1)),
            (widget,),
        )
        first = await search.aggregate(request)
        assert first.results[0].status == "error"
        assert first.results[0].code == "AGGREGATION_TIMEOUT"
        assert adapter.active == 0
        second = await search.aggregate(request)
        assert second.results[0].status == "ready"
        assert adapter.active == 0

    asyncio.run(run())
