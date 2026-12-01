"""Measure unique transport attempts through sharing, expiry and heavy refusal."""

import asyncio
from collections.abc import Callable
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from time import perf_counter
from urllib.parse import parse_qs

import httpx
import pytest
from asgi_app import create_app

from modules.core.observability import REGISTRY
from modules.search.contracts import (
    AbsoluteTimeRange,
    AggregateQuerySpec,
    FieldRequest,
    FieldSpec,
    HitsSpec,
    QuerySpec,
    SearchRequest,
)
from modules.search.errors import SearchError
from modules.search.service import Search
from modules.search.singleflight import OperationKey, SingleFlight, SourceScope
from modules.search.victorialogs.client import VictoriaLogsClient
from modules.search.victorialogs.errors import VictoriaLogsError

START = datetime(2026, 10, 1, tzinfo=UTC)
END = START + timedelta(minutes=1)
HITS = HitsSpec("*", START, END, "1s", 1)
HEAVY = AggregateQuerySpec(
    '* | stats quantile(.95,"duration") as metric_0', START, END, 1, 1, heavy=True
)
KEY = OperationKey.from_spec(SourceScope("synthetic"), HITS)


def _sample(name: str, **labels: str) -> float:
    return REGISTRY.get_sample_value(name, labels) or 0


def _metrics(kind: str) -> dict[str, float]:
    values = {}
    for status in (
        "success",
        "cancelled",
        "deadline",
        "deadline_queue",
        "aggregation_busy",
        "aggregation_capacity_unavailable",
    ):
        values[f"operation_{status}"] = _sample(
            "vui_upstream_operation_duration_seconds_count", kind=kind, status=status
        )
        values[f"request_{status}"] = _sample(
            "vui_upstream_requests_total", kind=kind, status=status
        )
    for outcome in ("acquired", "deadline", "cancelled", "heavy_capacity"):
        values[f"queue_{outcome}"] = _sample(
            "vui_upstream_queue_wait_seconds_count", kind=kind, outcome=outcome
        )
    values["cancellations"] = _sample("vui_upstream_cancellations_total", kind=kind)
    values["active_operations"] = _sample(
        "vui_upstream_request_duration_seconds_count", kind=kind
    )
    return values


def _changes(before: dict[str, float], kind: str) -> dict[str, float]:
    return {name: value - before[name] for name, value in _metrics(kind).items()}


def _assert_idle() -> None:
    assert _sample("vui_upstream_queued") == 0
    for kind in ("query", "hits", "aggregate", "fields"):
        assert _sample("vui_upstream_in_flight", kind=kind) == 0


async def _wait_for_state(predicate: Callable[[], bool]) -> None:
    async with asyncio.timeout(1):
        while not predicate():
            await asyncio.sleep(0)


def test_duplicate_http_pages_count_one_transport_attempt_and_two_responses() -> None:
    """Count each HTTP envelope while parsing the shared producer payload once."""
    before = _metrics("query")
    http_before = _sample(
        "vui_http_requests_total",
        method="POST",
        path="/api/v1/search/page",
        status="200",
    )
    rows_before = _sample("vui_parsed_logs_total", kind="query")

    async def run() -> None:
        release = asyncio.Event()
        calls = 0

        async def respond(_: httpx.Request) -> httpx.Response:
            nonlocal calls
            calls += 1
            await release.wait()
            return httpx.Response(
                200, content=b'{"_msg":"page"}\n{"_msg":"sentinel"}\n'
            )

        async with httpx.AsyncClient(
            base_url="http://synthetic", transport=httpx.MockTransport(respond)
        ) as upstream:
            search = Search(VictoriaLogsClient(upstream))
            async with httpx.AsyncClient(
                base_url="http://test",
                transport=httpx.ASGITransport(create_app(search)),
            ) as client:
                body = {
                    "query": "*",
                    "time_range": {
                        "type": "absolute",
                        "start": START.isoformat(),
                        "end": END.isoformat(),
                    },
                    "limit": 1,
                }
                tasks = [
                    asyncio.create_task(client.post("/api/v1/search/page", json=body))
                    for _ in range(2)
                ]
                try:
                    await _wait_for_state(
                        lambda: (
                            calls == 1
                            and any(
                                flight.subscribers == 2
                                for flight in search._singleflight._entries.values()
                            )
                        )
                    )
                    release.set()
                    one, two = await asyncio.gather(*tasks)
                    assert one.status_code == two.status_code == 200
                    assert one.json()["request_id"] != two.json()["request_id"]
                    assert one.json()["logs"] == two.json()["logs"]
                    assert calls == 1 and search._singleflight.inflight_count == 0
                finally:
                    release.set()
                    for task in tasks:
                        task.cancel()
                    await asyncio.gather(*tasks, return_exceptions=True)
                    await search.aclose()

    asyncio.run(run())
    changes = _changes(before, "query")
    assert (
        changes["operation_success"]
        == changes["request_success"]
        == changes["queue_acquired"]
        == 1
    )
    assert changes["active_operations"] == 1 and changes["cancellations"] == 0
    assert _sample("vui_parsed_logs_total", kind="query") - rows_before == 2
    assert (
        _sample(
            "vui_http_requests_total",
            method="POST",
            path="/api/v1/search/page",
            status="200",
        )
        - http_before
        == 2
    )
    _assert_idle()


def test_cancelling_one_page_subscriber_does_not_cancel_the_transport() -> None:
    """Keep one shared upstream operation active while the other subscriber waits."""
    before = _metrics("query")

    async def run() -> None:
        release = asyncio.Event()
        calls = 0

        async def respond(_: httpx.Request) -> httpx.Response:
            nonlocal calls
            calls += 1
            await release.wait()
            return httpx.Response(200, content=b'{"_msg":"page"}\n')

        async with httpx.AsyncClient(
            base_url="http://synthetic", transport=httpx.MockTransport(respond)
        ) as upstream:
            search = Search(VictoriaLogsClient(upstream))
            request = SearchRequest("*", AbsoluteTimeRange(START, END), 1)
            tasks = [asyncio.create_task(search.page(request)) for _ in range(2)]
            try:
                await _wait_for_state(
                    lambda: (
                        calls == 1
                        and any(
                            flight.subscribers == 2
                            for flight in search._singleflight._entries.values()
                        )
                    )
                )
                tasks[0].cancel()
                with pytest.raises(asyncio.CancelledError):
                    await tasks[0]
                assert _changes(before, "query")["cancellations"] == 0
                assert _sample("vui_upstream_in_flight", kind="query") == 1
                release.set()
                page = await tasks[1]
                assert page.logs[0].fields["_msg"] == "page" and calls == 1
            finally:
                release.set()
                for task in tasks:
                    task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)
                await search.aclose()

    asyncio.run(run())
    changes = _changes(before, "query")
    assert changes["cancellations"] == changes["operation_cancelled"] == 0
    assert changes["operation_success"] == changes["request_success"] == 1
    _assert_idle()


@pytest.mark.parametrize("queued", [False, True])
def test_fixed_singleflight_deadline_is_measured_as_deadline(queued: bool) -> None:
    """Classify the owning producer timer rather than its injected CancelledError."""
    before = _metrics("hits")

    async def run() -> None:
        started, release = asyncio.Event(), asyncio.Event()
        calls = 0

        async def respond(request: httpx.Request) -> httpx.Response:
            nonlocal calls
            calls += 1
            started.set()
            await release.wait()
            if request.url.path.endswith("/hits"):
                return httpx.Response(200, json={"hits": []})
            return httpx.Response(200, content=b'{"_msg":"blocker"}\n')

        async with httpx.AsyncClient(
            base_url="http://synthetic", transport=httpx.MockTransport(respond)
        ) as upstream:
            adapter = VictoriaLogsClient(upstream, max_concurrent=1, max_queued=2)
            pool = SingleFlight()
            blocker = None
            try:
                if queued:
                    blocker = asyncio.create_task(
                        adapter.query_logs(QuerySpec("*", START, END, 1, 1))
                    )
                    await asyncio.wait_for(started.wait(), 1)
                with pytest.raises(TimeoutError):
                    await pool.run(
                        KEY,
                        lambda deadline: adapter.query_hits(
                            replace(HITS, deadline=deadline)
                        ),
                        producer_timeout_seconds=0.03,
                        subscriber_deadline=None,
                    )
                assert calls == 1 and pool.inflight_count == adapter._waiting == 0
            finally:
                release.set()
                if blocker is not None:
                    await blocker
                await pool.aclose()

    asyncio.run(run())
    changes = _changes(before, "hits")
    assert changes["operation_deadline"] == changes["cancellations"] == 1
    assert changes["operation_cancelled"] == changes["queue_cancelled"] == 0
    assert changes["request_deadline_queue" if queued else "request_deadline"] == 1
    assert changes["queue_deadline" if queued else "queue_acquired"] == 1
    assert changes["active_operations"] == (0 if queued else 1)
    _assert_idle()


def test_early_user_cancel_remains_cancelled_after_original_deadline_and_cleanup() -> (
    None
):
    """Disarmed producer timers must not relabel a slow cancellation cleanup."""
    before = _metrics("hits")

    async def run() -> None:
        started, cleanup_started, release_cleanup = (asyncio.Event() for _ in range(3))
        calls = 0

        async def respond(_: httpx.Request) -> httpx.Response:
            nonlocal calls
            calls += 1
            if calls == 1:
                started.set()
                try:
                    await asyncio.Event().wait()
                finally:
                    cleanup_started.set()
                    await release_cleanup.wait()
            return httpx.Response(200, json={"hits": []})

        async with httpx.AsyncClient(
            base_url="http://synthetic", transport=httpx.MockTransport(respond)
        ) as upstream:
            adapter, pool = VictoriaLogsClient(upstream), SingleFlight()

            async def operation(deadline: float):
                return await adapter.query_hits(replace(HITS, deadline=deadline))

            subscriber = asyncio.create_task(
                pool.run(
                    KEY,
                    operation,
                    producer_timeout_seconds=0.05,
                    subscriber_deadline=None,
                )
            )
            try:
                await asyncio.wait_for(started.wait(), 1)
                subscriber.cancel()
                await asyncio.wait_for(cleanup_started.wait(), 1)
                await asyncio.sleep(0.08)
                assert not subscriber.done() and pool.inflight_count == 1
                assert _sample("vui_upstream_in_flight", kind="hits") == 1
                release_cleanup.set()
                with pytest.raises(asyncio.CancelledError):
                    await subscriber
                changes = _changes(before, "hits")
                assert (
                    changes["operation_cancelled"]
                    == changes["request_cancelled"]
                    == changes["cancellations"]
                    == 1
                )
                assert changes["operation_deadline"] == changes["request_deadline"] == 0
                assert (
                    await pool.run(
                        KEY,
                        operation,
                        producer_timeout_seconds=1,
                        subscriber_deadline=None,
                    )
                ).total == 0
                assert calls == 2 and pool.inflight_count == 0
            finally:
                release_cleanup.set()
                subscriber.cancel()
                await asyncio.gather(subscriber, return_exceptions=True)
                await pool.aclose()

    asyncio.run(run())
    _assert_idle()


def test_direct_user_cancel_stays_cancelled_when_cleanup_crosses_spec_deadline() -> (
    None
):
    """Elapsed transport deadlines cannot prove the cause of a direct cancellation."""
    before = _metrics("fields")

    async def run() -> None:
        started, cleanup_started, release_cleanup = (asyncio.Event() for _ in range(3))
        calls = 0

        async def respond(_: httpx.Request) -> httpx.Response:
            nonlocal calls
            calls += 1
            if calls == 1:
                started.set()
                try:
                    await asyncio.Event().wait()
                finally:
                    cleanup_started.set()
                    await release_cleanup.wait()
            return httpx.Response(200, json={"values": [{"value": "_msg", "hits": 1}]})

        async with httpx.AsyncClient(
            base_url="http://synthetic", transport=httpx.MockTransport(respond)
        ) as upstream:
            adapter = VictoriaLogsClient(upstream, max_concurrent=1, max_queued=1)
            spec = FieldSpec("*", START, END, 1, 1, deadline=perf_counter() + 0.05)
            task = asyncio.create_task(adapter.query_fields(spec))
            try:
                await asyncio.wait_for(started.wait(), 1)
                task.cancel()
                await asyncio.wait_for(cleanup_started.wait(), 1)
                await asyncio.sleep(0.08)
                assert not task.done()
                assert _sample("vui_upstream_in_flight", kind="fields") == 1
                release_cleanup.set()
                with pytest.raises(asyncio.CancelledError):
                    await task
                changes = _changes(before, "fields")
                assert (
                    changes["operation_cancelled"]
                    == changes["request_cancelled"]
                    == changes["cancellations"]
                    == 1
                )
                assert changes["operation_deadline"] == changes["request_deadline"] == 0
                assert await adapter.query_fields(replace(spec, deadline=None)) == (
                    "_msg",
                )
                assert calls == 2
            finally:
                release_cleanup.set()
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)

    asyncio.run(run())
    _assert_idle()


def test_search_fields_overall_timeout_is_measured_as_deadline() -> None:
    """Retain deadline outcomes for direct discovery under Search's owning timer."""
    before = _metrics("fields")

    async def run() -> None:
        started, cleaned = asyncio.Event(), asyncio.Event()
        calls = 0

        async def respond(_: httpx.Request) -> httpx.Response:
            nonlocal calls
            calls += 1
            if calls == 1:
                started.set()
                try:
                    await asyncio.Event().wait()
                finally:
                    cleaned.set()
            return httpx.Response(200, json={"values": [{"value": "_msg", "hits": 1}]})

        async with httpx.AsyncClient(
            base_url="http://synthetic", transport=httpx.MockTransport(respond)
        ) as upstream:
            adapter = VictoriaLogsClient(upstream, max_concurrent=1, max_queued=1)
            search = Search(adapter, overall_timeout_seconds=0.03)
            request = FieldRequest("*", AbsoluteTimeRange(START, END), 1)
            task = asyncio.create_task(search.fields(request))
            try:
                await asyncio.wait_for(started.wait(), 1)
                with pytest.raises(SearchError) as error:
                    await task
                assert error.value.code == "SEARCH_TIMEOUT" and cleaned.is_set()
                changes = _changes(before, "fields")
                assert (
                    changes["operation_deadline"]
                    == changes["request_deadline"]
                    == changes["cancellations"]
                    == 1
                )
                assert (
                    changes["operation_cancelled"] == changes["request_cancelled"] == 0
                )
                assert changes["active_operations"] == changes["queue_acquired"] == 1
                assert (await search.fields(request)).fields == ("_msg",)
                assert calls == 2
            finally:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
                await search.aclose()

    asyncio.run(run())
    _assert_idle()


@pytest.mark.parametrize("contour", ["single_slot", "reserved_queue", "heavy_active"])
def test_heavy_refusal_is_one_measured_attempt_without_http(contour: str) -> None:
    """Record early heavy transport rejection once and keep ordinary capacity usable."""
    before = _metrics("aggregate")

    async def run() -> None:
        starts, release = asyncio.Queue(), asyncio.Event()
        calls = 0

        async def respond(request: httpx.Request) -> httpx.Response:
            nonlocal calls
            calls += 1
            await starts.put(None)
            await release.wait()
            query = parse_qs(request.content.decode())["query"][0]
            payload = (
                b'{"metric_0":"12"}\n' if "quantile" in query else b'{"_msg":"page"}\n'
            )
            return httpx.Response(200, content=payload)

        async with httpx.AsyncClient(
            base_url="http://synthetic", transport=httpx.MockTransport(respond)
        ) as upstream:
            adapter = VictoriaLogsClient(
                upstream,
                max_concurrent=1 if contour == "single_slot" else 2,
                max_queued=1,
            )
            occupants = []
            try:
                if contour == "heavy_active":
                    occupants.append(
                        asyncio.create_task(adapter.query_aggregate(HEAVY))
                    )
                elif contour == "reserved_queue":
                    occupants.extend(
                        asyncio.create_task(
                            adapter.query_logs(QuerySpec("*", START, END, 1, 1))
                        )
                        for _ in range(2)
                    )
                for _ in occupants:
                    await asyncio.wait_for(starts.get(), 1)
                calls_before = calls
                code = (
                    "AGGREGATION_CAPACITY_UNAVAILABLE"
                    if contour == "single_slot"
                    else "AGGREGATION_BUSY"
                )
                with pytest.raises(VictoriaLogsError) as rejected:
                    await adapter.query_aggregate(HEAVY)
                assert rejected.value.code == code and calls == calls_before
                changes = _changes(before, "aggregate")
                assert (
                    changes[f"operation_{code.lower()}"]
                    == changes[f"request_{code.lower()}"]
                    == changes["queue_heavy_capacity"]
                    == 1
                )
                assert changes["active_operations"] == changes["cancellations"] == 0
                release.set()
                await asyncio.gather(*occupants)
                page = await adapter.query_logs(QuerySpec("*", START, END, 1, 1))
                assert page[0].fields["_msg"] == "page"
            finally:
                release.set()
                for task in occupants:
                    task.cancel()
                await asyncio.gather(*occupants, return_exceptions=True)

    asyncio.run(run())
    _assert_idle()
