"""Prove heavy queue bounds, cancellation cleanup and event-page progress."""

import asyncio
from datetime import UTC, datetime, timedelta
from time import perf_counter
from urllib.parse import parse_qs

import httpx
import pytest

from modules.search.aggregation.admission import HeavyAdmission
from modules.search.aggregation.budgets import AggregationBudgets
from modules.search.aggregation.contracts import (
    AggregationRequest,
    AggregationSpec,
    MetricSpec,
)
from modules.search.contracts import (
    AggregateBatchRequest,
    AggregateQuerySpec,
    QuerySpec,
    RelativeTimeRange,
    SearchRequest,
)
from modules.search.errors import SearchError
from modules.search.service import Search
from modules.search.victorialogs.client import VictoriaLogsClient

START = datetime(2026, 10, 1, tzinfo=UTC)


def test_finite_queue_rejects_overflow_and_releases_cancelled_waiter() -> None:
    """A full heavy queue cannot grow and cancelled waiters do not leak slots."""

    async def run() -> None:
        admission = HeavyAdmission(1, 1)
        waiting = asyncio.Event()
        release = asyncio.Event()

        async def waiter() -> None:
            waiting.set()
            async with admission.reserve(perf_counter() + 1):
                await release.wait()

        async with admission.reserve(perf_counter() + 1):
            queued = asyncio.create_task(waiter())
            await waiting.wait()
            with pytest.raises(SearchError) as caught:
                async with admission.reserve(perf_counter() + 1):
                    pytest.fail("overflow must be rejected")
            assert caught.value.code == "AGGREGATION_BUSY" and caught.value.retryable
            queued.cancel()
            with pytest.raises(asyncio.CancelledError):
                await queued
            assert admission._waiting == 0
        async with admission.reserve(perf_counter() + 1):
            assert not admission._waiting

    asyncio.run(run())


def test_heavy_deadline_covers_queue_and_releases_capacity() -> None:
    """A queue timeout uses the original deadline and leaves no lingering task."""

    async def run() -> None:
        admission = HeavyAdmission(1, 1)
        async with admission.reserve(perf_counter() + 1):
            with pytest.raises(TimeoutError):
                async with admission.reserve(perf_counter() + 0.01):
                    pytest.fail("timed out work must not start")
            assert admission._waiting == 0
        async with admission.reserve(perf_counter() + 1):
            pass

    asyncio.run(run())


def test_cancelled_active_batch_releases_heavy_and_transport_capacity() -> None:
    """Cancellation stops upstream work and permits a subsequent heavy batch."""

    async def run() -> None:
        started = asyncio.Event()
        stopped = asyncio.Event()
        calls = 0

        async def handler(_: httpx.Request) -> httpx.Response:
            nonlocal calls
            calls += 1
            if calls == 1:
                started.set()
                try:
                    await asyncio.Event().wait()
                finally:
                    stopped.set()
            return httpx.Response(200, content=b'{"metric_0":"1"}\n')

        async with httpx.AsyncClient(
            base_url="https://logs.test", transport=httpx.MockTransport(handler)
        ) as upstream:
            adapter = VictoriaLogsClient(upstream, max_concurrent=2, max_queued=2)
            search = Search(adapter)
            active = asyncio.create_task(search.aggregate(_batch("active")))
            await asyncio.wait_for(started.wait(), 1)
            active.cancel()
            with pytest.raises(asyncio.CancelledError):
                await active
            assert stopped.is_set() and adapter._heavy_inflight == 0
            result = await asyncio.wait_for(search.aggregate(_batch("next")), 1)
            assert result.results[0].status == "ready" and calls == 2

    asyncio.run(run())


def _batch(widget: str) -> AggregateBatchRequest:
    return AggregateBatchRequest(
        "*",
        RelativeTimeRange(timedelta(minutes=15)),
        (
            AggregationRequest(
                widget,
                f'_msg:="{widget}"',
                AggregationSpec(
                    (), (MetricSpec("p95", "percentile", "duration", 0.95),), (), None
                ),
            ),
        ),
    )


def test_page_progress_and_bounded_heavy_admission_across_batches() -> None:
    """Heavy work and its finite queue cannot occupy every transport slot."""

    async def run() -> None:
        started = asyncio.Event()
        release = asyncio.Event()
        heavy_calls = 0

        async def handler(request: httpx.Request) -> httpx.Response:
            nonlocal heavy_calls
            if request.url.path.endswith("/hits"):
                return httpx.Response(
                    200,
                    json={"hits": [{"timestamps": [START.isoformat()], "values": [1]}]},
                )
            query = parse_qs(request.content.decode())["query"][0]
            if "quantile" in query:
                heavy_calls += 1
                started.set()
                await release.wait()
                return httpx.Response(200, content=b'{"metric_0":"12"}\n')
            return httpx.Response(200, content=b'{"_msg":"event page"}\n')

        async with httpx.AsyncClient(
            base_url="https://logs.test", transport=httpx.MockTransport(handler)
        ) as upstream:
            adapter = VictoriaLogsClient(upstream, max_concurrent=2, max_queued=2)
            search = Search(
                adapter, aggregation_budgets=AggregationBudgets(heavy_max_queued=1)
            )
            active = asyncio.create_task(search.aggregate(_batch("active")))
            await asyncio.wait_for(started.wait(), 1)
            queued = asyncio.create_task(search.aggregate(_batch("queued")))
            await asyncio.sleep(0)
            await asyncio.sleep(0)
            overflow = await asyncio.wait_for(search.aggregate(_batch("overflow")), 1)
            assert overflow.results[0].status == "error"
            assert overflow.results[0].code == "AGGREGATION_BUSY"
            page = await asyncio.wait_for(
                search.execute(
                    SearchRequest(
                        "*", RelativeTimeRange(timedelta(minutes=15)), 10, offset=0
                    )
                ),
                1,
            )
            assert page.logs[0].fields["_msg"] == "event page"
            assert heavy_calls == 1 and not active.done()
            release.set()
            results = await asyncio.gather(active, queued)
            assert all(result.results[0].status == "ready" for result in results)
            assert heavy_calls == 2 and adapter._heavy_inflight == 0

    asyncio.run(run())


@pytest.mark.parametrize("concurrent, queued", [(1, 1), (2, 1)])
def test_transport_reserves_capacity_and_last_queue_place(
    concurrent: int, queued: int
) -> None:
    """Reject heavy work if admitting it would exhaust the page reserve."""

    async def run() -> None:
        release = asyncio.Event()
        starts = asyncio.Queue()
        heavy_called = False

        async def handler(request: httpx.Request) -> httpx.Response:
            nonlocal heavy_called
            query = parse_qs(request.content.decode())["query"][0]
            if "quantile" in query:
                heavy_called = True
            await starts.put(None)
            await release.wait()
            return httpx.Response(200, content=b'{"_msg":"fixture"}\n')

        async with httpx.AsyncClient(
            base_url="https://logs.test", transport=httpx.MockTransport(handler)
        ) as upstream:
            adapter = VictoriaLogsClient(
                upstream, max_concurrent=concurrent, max_queued=queued
            )
            spec = QuerySpec("*", START, START + timedelta(minutes=15), 1, 1)
            active = [
                asyncio.create_task(adapter.query_logs(spec)) for _ in range(concurrent)
            ]
            for _ in active:
                await asyncio.wait_for(starts.get(), 1)
            with pytest.raises(SearchError) as caught:
                await adapter.query_aggregate(
                    AggregateQuerySpec(
                        '* | stats quantile(.95,"duration")',
                        START,
                        START + timedelta(minutes=15),
                        1,
                        1,
                        heavy=True,
                    )
                )
            assert caught.value.code == (
                "AGGREGATION_CAPACITY_UNAVAILABLE"
                if concurrent == 1
                else "AGGREGATION_BUSY"
            )
            assert not heavy_called and adapter._heavy_inflight == 0
            page = asyncio.create_task(adapter.query_logs(spec))
            await asyncio.sleep(0)
            release.set()
            assert (await page)[0].fields["_msg"] == "fixture"
            await asyncio.gather(*active)

    asyncio.run(run())


def test_legacy_disabled_transport_keeps_heavy_budget_finite() -> None:
    """Explicit None keeps legacy semantics while Search still bounds heavy work."""

    async def run() -> None:
        async with httpx.AsyncClient(
            base_url="https://logs.test",
            transport=httpx.MockTransport(
                lambda _: httpx.Response(200, content=b'{"metric_0":"1"}\n')
            ),
        ) as upstream:
            search = Search(
                VictoriaLogsClient(upstream, max_concurrent=None, max_queued=None),
                max_concurrent_aggregates=None,
            )
            result = await search.aggregate(_batch("test"))
            assert result.results[0].status == "ready"
            assert search.query_limits["heavy_aggregate_max_concurrent"] == 1

    asyncio.run(run())
