"""Verify singleflight against combined search, aggregate, and source lifecycle."""

import asyncio
from datetime import UTC, datetime, timedelta
from types import TracebackType
from typing import cast

import httpx
import pytest
from asgi_app import create_app
from django.conf import settings as django_settings

from modules.core import lifespan_manager
from modules.core.types import JsonScalar
from modules.search.aggregation.contracts import (
    AggregationReady,
    AggregationRequest,
    AggregationSpec,
    MetricSpec,
)
from modules.search.contracts import (
    AbsoluteTimeRange,
    AggregateBatchRequest,
    AggregateQuerySpec,
    FieldSpec,
    HitsSeries,
    HitsSpec,
    LogEvent,
    QuerySpec,
    RelativeTimeRange,
    SearchRequest,
)
from modules.search.errors import SearchError
from modules.search.service import Search
from modules.search.victorialogs.client import VictoriaLogsClient
from vui.settings import parse_sources

START = datetime(2026, 10, 1, tzinfo=UTC)
WINDOW = AbsoluteTimeRange(START, START + timedelta(minutes=1))
REQUEST = SearchRequest("*", WINDOW, 100, offset=0)


class GateBackend:
    """Hold typed source operations until the test releases them."""

    def __init__(self) -> None:
        self.release = asyncio.Event()
        self.started: asyncio.Queue[str] = asyncio.Queue()
        self.logs: list[QuerySpec] = []
        self.hits: list[HitsSpec] = []
        self.aggregates: list[AggregateQuerySpec] = []
        self.active = 0

    async def _wait(self, operation: str) -> None:
        self.active += 1
        self.started.put_nowait(operation)
        try:
            await self.release.wait()
        finally:
            self.active -= 1

    async def query_logs(self, spec: QuerySpec) -> list[LogEvent]:
        """Return one message through the query seam."""
        self.logs.append(spec)
        await self._wait("query")
        return [LogEvent({"_msg": "synthetic event"})]

    async def query_hits(self, spec: HitsSpec) -> HitsSeries:
        """Return one exact hits bucket."""
        self.hits.append(spec)
        await self._wait("hits")
        return HitsSeries((spec.start,), (1,), 1)

    async def query_fields(self, spec: FieldSpec) -> tuple[str, ...]:
        """Keep discovery outside this performance requirement."""
        return ()

    async def query_aggregate(
        self, spec: AggregateQuerySpec
    ) -> list[dict[str, JsonScalar]]:
        """Return a raw metric alias before request-scoped normalization."""
        self.aggregates.append(spec)
        await self._wait("aggregate")
        return [{"metric_0": 1}]


def test_combined_search_shares_payload_and_preserves_snapshot_identity() -> None:
    """Keep existing combined API semantics while collapsing duplicate work."""

    async def run() -> None:
        backend = GateBackend()
        ids = iter(("first", "second", "fresh"))
        search = Search(backend, request_id_factory=lambda: next(ids))
        tasks = [asyncio.create_task(search.execute(REQUEST)) for _ in range(2)]
        assert {await backend.started.get(), await backend.started.get()} == {
            "query",
            "hits",
        }
        backend.release.set()
        first, second = await asyncio.gather(*tasks)
        assert first.request_id == "first"
        assert second.request_id == "second"
        assert first.logs == second.logs
        assert first.hits == second.hits
        assert first.total_count == second.total_count == 1
        assert len(backend.logs) == len(backend.hits) == 1
        assert backend.logs[0].request_id is backend.hits[0].request_id is None
        fresh = await search.execute(REQUEST)
        assert fresh.request_id == "fresh"
        assert len(backend.logs) == len(backend.hits) == 2
        await search.aclose()

    asyncio.run(run())


def test_http_search_returns_two_independent_envelopes_from_one_upstream_pair() -> None:
    """Preserve the public combined response and each request's identity."""

    async def run() -> None:
        backend = GateBackend()
        all_started = asyncio.Event()
        ids: list[str] = []

        def identify() -> str:
            request_id = f"request-{len(ids) + 1}"
            ids.append(request_id)
            if len(ids) == 2:
                all_started.set()
            return request_id

        search = Search(backend, request_id_factory=identify)
        async with httpx.AsyncClient(
            base_url="http://test", transport=httpx.ASGITransport(create_app(search))
        ) as client:
            payload = {
                "query": "*",
                "time_range": {
                    "type": "absolute",
                    "start": WINDOW.start.isoformat(),
                    "end": WINDOW.end.isoformat(),
                },
                "limit": 100,
                "offset": 0,
            }
            responses = asyncio.gather(
                client.post("/api/v1/search", json=payload),
                client.post("/api/v1/search", json=payload),
            )
            await all_started.wait()
            await backend.started.get()
            await backend.started.get()
            await asyncio.sleep(0)
            backend.release.set()
            first, second = await responses
        assert first.status_code == second.status_code == 200
        one, two = first.json(), second.json()
        assert {one["request_id"], two["request_id"]} == {"request-1", "request-2"}
        assert one["logs"] == two["logs"]
        assert one["hits"] == two["hits"]
        assert one["resolved_time_range"] == two["resolved_time_range"]
        assert one["total_count"] == two["total_count"] == 1
        assert one["warnings"] == two["warnings"] == []
        assert len(backend.logs) == len(backend.hits) == 1
        await search.aclose()

    asyncio.run(run())


def test_aggregate_deduplicates_before_semaphore_and_normalizes_each_widget() -> None:
    """Share compiled rows while retaining caller-owned widget and metric IDs."""

    async def run() -> None:
        backend = GateBackend()
        search = Search(backend, max_concurrent_aggregates=1)

        def request(widget_id: str, metric_id: str) -> AggregateBatchRequest:
            return AggregateBatchRequest(
                "*",
                WINDOW,
                (
                    AggregationRequest(
                        widget_id,
                        "level:INFO",
                        AggregationSpec(
                            (), (MetricSpec(metric_id, "count", None, None),), (), None
                        ),
                    ),
                ),
            )

        responses = asyncio.gather(
            search.aggregate(request("one", "count-one")),
            search.aggregate(request("two", "count-two")),
        )
        assert await backend.started.get() == "aggregate"
        backend.release.set()
        first, second = await responses
        assert first.request_id != second.request_id
        assert first.results[0].widget_id == "one"
        assert second.results[0].widget_id == "two"
        assert isinstance(first.results[0], AggregationReady)
        assert isinstance(second.results[0], AggregationReady)
        assert first.results[0].rows[0].values == {"count-one": 1}
        assert second.results[0].rows[0].values == {"count-two": 1}
        assert len(backend.aggregates) == 1
        assert backend.aggregates[0].request_id is None
        await search.aclose()

    asyncio.run(run())


def test_relative_search_windows_remain_distinct_when_resolution_moves() -> None:
    """Share the resolved absolute interval, never merely a relative preset."""

    async def run() -> None:
        backend = GateBackend()
        clocks = iter((START, START + timedelta(seconds=1)))
        search = Search(backend, clock=lambda: next(clocks))
        request = SearchRequest("*", RelativeTimeRange(timedelta(minutes=1)), 100)
        responses = asyncio.gather(search.execute(request), search.execute(request))
        for _ in range(4):
            await backend.started.get()
        backend.release.set()
        first, second = await responses
        assert first.resolved_time_range != second.resolved_time_range
        assert len(backend.logs) == len(backend.hits) == 2
        await search.aclose()

    asyncio.run(run())


def test_late_search_keeps_logs_when_the_shared_hits_producer_expires() -> None:
    """Keep hits expiration recoverable while a later caller still has time."""

    class ReadyLogsSlowHits(GateBackend):
        async def query_logs(self, spec: QuerySpec) -> list[LogEvent]:
            self.logs.append(spec)
            return [LogEvent({"_msg": "synthetic event"})]

    async def run() -> None:
        backend = ReadyLogsSlowHits()
        search = Search(
            backend,
            overall_timeout_seconds=0.2,
            count_overall_timeout_seconds=0.2,
        )
        first = asyncio.create_task(search.execute(REQUEST))
        assert await backend.started.get() == "hits"
        await asyncio.sleep(0.05)
        second = asyncio.create_task(search.execute(REQUEST))
        with pytest.raises(SearchError) as caught:
            await first
        assert caught.value.code == "SEARCH_TIMEOUT"
        snapshot = await second
        assert snapshot.logs[0].fields["_msg"] == "synthetic event"
        assert snapshot.warnings[0].code == "UPSTREAM_TIMEOUT"
        assert snapshot.warnings[0].retryable
        assert snapshot.total_count is None
        assert len(backend.logs) == 2
        assert len(backend.hits) == 1
        assert backend.active == 0
        await search.aclose()

    asyncio.run(run())


def test_combined_search_joins_before_transport_queue_admission() -> None:
    """Let duplicates join despite a queue sized for only one unique waiter."""

    async def run() -> None:
        started, release = asyncio.Event(), asyncio.Event()
        requests: list[httpx.Request] = []

        async def respond(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            started.set()
            await release.wait()
            if request.url.path.endswith("/hits"):
                return httpx.Response(200, json={"hits": []})
            return httpx.Response(200, content='{"_msg":"synthetic event"}\n')

        async with httpx.AsyncClient(
            base_url="http://source", transport=httpx.MockTransport(respond)
        ) as http_client:
            adapter = VictoriaLogsClient(http_client, max_concurrent=1, max_queued=1)
            search = Search(adapter)
            responses = asyncio.gather(search.execute(REQUEST), search.execute(REQUEST))
            await started.wait()
            assert adapter._waiting == 1
            release.set()
            snapshots = await responses
            assert len(requests) == 2
            assert all(not snapshot.warnings for snapshot in snapshots)
            assert adapter._waiting == 0
            await search.aclose()

    asyncio.run(run())


def test_timeout_releases_transport_queue_without_starting_duplicate_http() -> None:
    """Expire waiting producers within the same deadline and free their queue slots."""

    async def run() -> None:
        started, release = asyncio.Event(), asyncio.Event()
        calls = 0

        async def respond(_: httpx.Request) -> httpx.Response:
            nonlocal calls
            calls += 1
            started.set()
            await release.wait()
            return httpx.Response(200, json={"hits": []})

        async with httpx.AsyncClient(
            base_url="http://source", transport=httpx.MockTransport(respond)
        ) as http_client:
            adapter = VictoriaLogsClient(http_client, max_concurrent=1, max_queued=2)
            blocker = asyncio.create_task(
                adapter.query_hits(
                    HitsSpec("blocker", WINDOW.start, WINDOW.end, "1s", 8)
                )
            )
            await started.wait()
            search = Search(adapter, overall_timeout_seconds=0.03)
            outcomes = await asyncio.gather(
                search.execute(REQUEST), search.execute(REQUEST), return_exceptions=True
            )
            assert all(isinstance(outcome, SearchError) for outcome in outcomes)
            assert all(
                cast(SearchError, outcome).code == "SEARCH_TIMEOUT"
                for outcome in outcomes
            )
            assert calls == 1
            assert adapter._waiting == 0
            release.set()
            await blocker
            await search.aclose()

    asyncio.run(run())


def test_lifespan_drains_producers_before_http_client_close(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Close source-level tasks before releasing the transport they use."""

    async def run() -> None:
        active = 0
        started: asyncio.Queue[None] = asyncio.Queue()
        close_observations: list[int] = []

        async def respond(_: httpx.Request) -> httpx.Response:
            nonlocal active
            active += 1
            started.put_nowait(None)
            try:
                await asyncio.Event().wait()
                return httpx.Response(200, json={"hits": []})
            finally:
                active -= 1

        class TrackedClient(httpx.AsyncClient):
            async def __aexit__(
                self,
                exc_type: type[BaseException] | None = None,
                exc_value: BaseException | None = None,
                traceback: TracebackType | None = None,
            ) -> None:
                close_observations.append(active)
                await super().__aexit__(exc_type, exc_value, traceback)

        client = TrackedClient(
            base_url="http://source", transport=httpx.MockTransport(respond)
        )
        monkeypatch.setattr(lifespan_manager, "_source_client", lambda _: client)
        monkeypatch.setattr(
            django_settings,
            "VUI_SOURCES",
            parse_sources(
                '[{"id":"one","name":"One","base_url":"http://source","auth_kind":"none"}]'
            ),
        )
        async with lifespan_manager.lifespan_manager() as state:
            executor = state["search_registry"].select("one")
            task = asyncio.create_task(executor.execute(REQUEST))
            await started.get()
            await started.get()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert active == 0
        assert close_observations == [0]
        assert client.is_closed

    asyncio.run(run())
