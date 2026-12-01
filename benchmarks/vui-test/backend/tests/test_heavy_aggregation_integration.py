"""Prove heavy admission composes with pages, counts and nested queue lifetimes."""

import asyncio
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from time import perf_counter
from urllib.parse import parse_qs

import httpx
import pytest

from modules.search.aggregation.budgets import AggregationBudgets
from modules.search.aggregation.contracts import (
    AggregationRequest,
    AggregationSpec,
    MetricSpec,
)
from modules.search.contracts import (
    AbsoluteTimeRange,
    AggregateBatchRequest,
    AggregateQuerySpec,
    QuerySpec,
    SearchHitsRequest,
    SearchRequest,
)
from modules.search.service import Search
from modules.search.victorialogs.client import VictoriaLogsClient

START = datetime(2026, 10, 1, tzinfo=UTC)
END = START + timedelta(minutes=15)
TIME_RANGE = AbsoluteTimeRange(START, END)


def _heavy_batch(*widget_ids: str) -> AggregateBatchRequest:
    return AggregateBatchRequest(
        "*",
        TIME_RANGE,
        tuple(
            AggregationRequest(
                widget_id,
                f'_msg:="{widget_id}"',
                AggregationSpec(
                    (), (MetricSpec("p95", "percentile", "duration", 0.95),), (), None
                ),
            )
            for widget_id in widget_ids
        ),
    )


def _heavy_spec(deadline: float) -> AggregateQuerySpec:
    return AggregateQuerySpec(
        '* | stats quantile(.95,"duration") as metric_0',
        START,
        END,
        1,
        1,
        deadline=deadline,
        heavy=True,
    )


async def _wait_for_state(predicate: Callable[[], bool]) -> None:
    """Wait for the intended queue contour without unbounded polling."""
    async with asyncio.timeout(1):
        while not predicate():
            await asyncio.sleep(0)


def test_page_progress_with_heavy_queue_and_independent_count() -> None:
    """Publish a sentinel page while heavy work and its independent count wait."""

    async def run() -> None:
        heavy_started = asyncio.Event()
        count_started = asyncio.Event()
        release_heavy = asyncio.Event()
        release_count = asyncio.Event()
        heavy_calls = 0
        page_calls = 0
        count_calls = 0

        async def respond(request: httpx.Request) -> httpx.Response:
            nonlocal heavy_calls, page_calls, count_calls
            if request.url.path.endswith("/hits"):
                count_calls += 1
                count_started.set()
                await release_count.wait()
                return httpx.Response(
                    200,
                    json={
                        "hits": [
                            {
                                "timestamps": [START.isoformat()],
                                "values": [2],
                                "total": 2,
                            }
                        ]
                    },
                )
            query = parse_qs(request.content.decode())["query"][0]
            if "quantile" in query:
                heavy_calls += 1
                heavy_started.set()
                await release_heavy.wait()
                return httpx.Response(200, content=b'{"metric_0":"12"}\n')
            page_calls += 1
            return httpx.Response(
                200, content=b'{"_msg":"page"}\n{"_msg":"sentinel"}\n'
            )

        async with httpx.AsyncClient(
            base_url="http://synthetic", transport=httpx.MockTransport(respond)
        ) as upstream:
            adapter = VictoriaLogsClient(upstream, max_concurrent=3, max_queued=3)
            search = Search(
                adapter,
                clock=lambda: END,
                aggregation_budgets=AggregationBudgets(heavy_max_queued=1),
            )
            active = asyncio.create_task(search.aggregate(_heavy_batch("active")))
            queued = None
            count = None
            try:
                await asyncio.wait_for(heavy_started.wait(), 1)
                queued = asyncio.create_task(search.aggregate(_heavy_batch("queued")))
                await _wait_for_state(lambda: search._heavy_admission._waiting == 1)
                count = asyncio.create_task(
                    search.hits(SearchHitsRequest("*", TIME_RANGE))
                )
                await asyncio.wait_for(count_started.wait(), 1)
                overflow = await search.aggregate(_heavy_batch("overflow"))
                assert overflow.results[0].status == "error"
                assert overflow.results[0].code == "AGGREGATION_BUSY"

                page = await asyncio.wait_for(
                    search.page(SearchRequest("*", TIME_RANGE, 1, offset=0)), 1
                )
                assert page.logs[0].fields["_msg"] == "page"
                assert page.has_next and page.timings_ms.hits == 0
                assert not active.done() and not queued.done() and not count.done()
                assert (page_calls, heavy_calls, count_calls) == (1, 1, 1)

                release_heavy.set()
                release_count.set()
                first, second, hits = await asyncio.gather(active, queued, count)
                assert first.results[0].status == second.results[0].status == "ready"
                assert hits.hits.total == 2 and heavy_calls == 2
                assert search._heavy_admission._waiting == adapter._heavy_inflight == 0
            finally:
                tasks = [task for task in (active, queued, count) if task is not None]
                for task in tasks:
                    task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)

    asyncio.run(run())


@pytest.mark.parametrize("termination", ["cancel", "deadline"])
def test_queued_heavy_transport_cleanup_allows_subsequent_progress(termination) -> None:
    """Release a queued heavy reservation without issuing HTTP after termination."""

    async def run() -> None:
        starts = asyncio.Queue()
        release_pages = asyncio.Event()
        heavy_calls = 0

        async def respond(request: httpx.Request) -> httpx.Response:
            nonlocal heavy_calls
            query = parse_qs(request.content.decode())["query"][0]
            if "quantile" in query:
                heavy_calls += 1
                return httpx.Response(200, content=b'{"metric_0":"12"}\n')
            await starts.put(None)
            await release_pages.wait()
            return httpx.Response(200, content=b'{"_msg":"page"}\n')

        async with httpx.AsyncClient(
            base_url="http://synthetic", transport=httpx.MockTransport(respond)
        ) as upstream:
            adapter = VictoriaLogsClient(upstream, max_concurrent=2, max_queued=2)
            page_spec = QuerySpec("*", START, END, 1, 1)
            pages = [
                asyncio.create_task(adapter.query_logs(page_spec)) for _ in range(2)
            ]
            heavy = None
            try:
                for _ in pages:
                    await asyncio.wait_for(starts.get(), 1)
                lifetime = 0.05 if termination == "deadline" else 1
                heavy = asyncio.create_task(
                    adapter.query_aggregate(_heavy_spec(perf_counter() + lifetime))
                )
                await _wait_for_state(
                    lambda: adapter._waiting == 1 and adapter._heavy_inflight == 1
                )
                if termination == "cancel":
                    heavy.cancel()
                    with pytest.raises(asyncio.CancelledError):
                        await heavy
                else:
                    done, _ = await asyncio.wait((heavy,), timeout=0.5)
                    assert heavy in done, "the original deadline must stop queued work"
                    with pytest.raises(TimeoutError):
                        heavy.result()
                assert adapter._waiting == adapter._heavy_inflight == heavy_calls == 0

                release_pages.set()
                assert all(
                    page[0].fields["_msg"] == "page"
                    for page in await asyncio.gather(*pages)
                )
                rows = await asyncio.wait_for(
                    adapter.query_aggregate(_heavy_spec(perf_counter() + 1)), 1
                )
                assert rows == [{"metric_0": "12"}] and heavy_calls == 1
                page = await asyncio.wait_for(adapter.query_logs(page_spec), 1)
                assert page[0].fields["_msg"] == "page"
                assert adapter._waiting == adapter._heavy_inflight == 0
            finally:
                tasks = [*pages, *([heavy] if heavy is not None else [])]
                for task in tasks:
                    task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)

    asyncio.run(run())


def test_batch_deadline_cleans_active_heavy_and_all_three_queue_layers() -> None:
    """Cancel HTTP, transport, aggregate and heavy waits before the next batch."""

    async def run() -> None:
        page_starts = asyncio.Queue()
        release_pages = asyncio.Event()
        heavy_started = asyncio.Event()
        heavy_stopped = asyncio.Event()
        heavy_calls = 0

        async def respond(request: httpx.Request) -> httpx.Response:
            nonlocal heavy_calls
            query = parse_qs(request.content.decode())["query"][0]
            if "quantile" in query:
                heavy_calls += 1
                if heavy_calls == 1:
                    heavy_started.set()
                    try:
                        await asyncio.Event().wait()
                    finally:
                        heavy_stopped.set()
                return httpx.Response(200, content=b'{"metric_0":"12"}\n')
            await page_starts.put(None)
            await release_pages.wait()
            return httpx.Response(200, content=b'{"_msg":"page"}\n')

        async with httpx.AsyncClient(
            base_url="http://synthetic", transport=httpx.MockTransport(respond)
        ) as upstream:
            adapter = VictoriaLogsClient(upstream, max_concurrent=3, max_queued=3)
            search = Search(
                adapter,
                clock=lambda: END,
                aggregate_overall_timeout_seconds=0.1,
                max_concurrent_aggregates=2,
                aggregation_budgets=AggregationBudgets(
                    heavy_max_concurrent=3, heavy_max_queued=1
                ),
            )
            page_request = SearchRequest("*", TIME_RANGE, 1, offset=0)
            pages = [
                asyncio.create_task(
                    search.page(SearchRequest("*", TIME_RANGE, 1, offset=offset))
                )
                for offset in range(2)
            ]
            batch = None
            try:
                for _ in pages:
                    await asyncio.wait_for(page_starts.get(), 1)
                batch = asyncio.create_task(
                    search.aggregate(
                        _heavy_batch("active", "transport", "aggregate", "heavy")
                    )
                )
                await asyncio.wait_for(heavy_started.wait(), 1)
                await _wait_for_state(
                    lambda: (
                        adapter._heavy_inflight == 2
                        and adapter._waiting == 1
                        and search._heavy_admission._waiting == 1
                    )
                )
                assert heavy_calls == 1 and not batch.done()
                done, _ = await asyncio.wait((batch,), timeout=0.5)
                assert batch in done, "the batch deadline must stop every queue layer"
                result = batch.result()
                assert all(
                    item.status == "error" and item.code == "AGGREGATION_TIMEOUT"
                    for item in result.results
                )
                assert heavy_stopped.is_set() and heavy_calls == 1
                assert (
                    adapter._waiting
                    == adapter._heavy_inflight
                    == search._heavy_admission._waiting
                    == 0
                )

                release_pages.set()
                assert all(
                    page.logs[0].fields["_msg"] == "page"
                    for page in await asyncio.gather(*pages)
                )
                next_batch = await asyncio.wait_for(
                    search.aggregate(_heavy_batch("next")), 1
                )
                assert next_batch.results[0].status == "ready"
                assert heavy_calls == 2
                next_page = await asyncio.wait_for(search.page(page_request), 1)
                assert next_page.logs[0].fields["_msg"] == "page"
            finally:
                tasks = [*pages, *([batch] if batch is not None else [])]
                for task in tasks:
                    task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)

    asyncio.run(run())
