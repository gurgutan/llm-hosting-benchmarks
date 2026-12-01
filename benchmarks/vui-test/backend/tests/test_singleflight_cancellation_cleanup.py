"""Protect asynchronous resource cleanup from deadline and shutdown cancellation."""

import asyncio
from datetime import UTC, datetime, timedelta
from types import TracebackType
from typing import cast

import httpx
import pytest
from django.conf import settings as django_settings

from modules.core import lifespan_manager
from modules.search.contracts import AbsoluteTimeRange, QuerySpec, SearchRequest
from modules.search.errors import SearchError
from modules.search.service import Search
from modules.search.singleflight import (
    OperationKey,
    ProducerTimeoutError,
    SingleFlight,
    SourceScope,
)
from vui.settings import parse_sources

START = datetime(2026, 10, 1, tzinfo=UTC)
END = START + timedelta(minutes=1)
KEY = OperationKey.from_spec(SourceScope("synthetic"), QuerySpec("*", START, END, 1, 1))


class CleanupProbe:
    """Hold a resource until its asynchronous cancellation cleanup completes."""

    def __init__(self) -> None:
        self.capacity = asyncio.Semaphore(1)
        self.started = asyncio.Event()
        self.release = asyncio.Event()
        self.cleanup_started = asyncio.Event()
        self.release_cleanup = asyncio.Event()
        self.cleanup_finished = False
        self.cleanup_interrupted = False
        self.calls = 0

    async def run(self, deadline: float) -> str:
        """Keep resource release dependent on finishing asynchronous cleanup."""
        await self.capacity.acquire()
        self.calls += 1
        self.started.set()
        try:
            await self.release.wait()
            return "payload"
        finally:
            self.cleanup_started.set()
            try:
                await self.release_cleanup.wait()
            except asyncio.CancelledError:
                self.cleanup_interrupted = True
                raise
            self.capacity.release()
            self.cleanup_finished = True


@pytest.mark.parametrize("repeat_cancel", [False, True])
def test_retirement_cleanup_survives_original_producer_deadline(repeat_cancel) -> None:
    """Retain a cancelling producer until cleanup, even after its fixed deadline."""

    async def run() -> None:
        pool, probe = SingleFlight(max_entries=1), CleanupProbe()
        subscriber = asyncio.create_task(
            pool.run(
                KEY, probe.run, producer_timeout_seconds=0.05, subscriber_deadline=None
            )
        )
        try:
            await asyncio.wait_for(probe.started.wait(), 1)
            subscriber.cancel()
            await asyncio.wait_for(probe.cleanup_started.wait(), 1)
            if repeat_cancel:
                subscriber.cancel()
            await asyncio.sleep(0.08)
            assert not probe.cleanup_interrupted and not probe.cleanup_finished
            assert not subscriber.done() and probe.capacity.locked()
            assert pool.inflight_count == probe.calls == 1
            with pytest.raises(ProducerTimeoutError):
                await pool.run(
                    KEY,
                    probe.run,
                    producer_timeout_seconds=10,
                    subscriber_deadline=None,
                )
            assert probe.calls == 1

            probe.release_cleanup.set()
            with pytest.raises(asyncio.CancelledError):
                await subscriber
            assert probe.cleanup_finished and not probe.capacity.locked()
            assert pool.inflight_count == 0
            probe.release.set()
            assert (
                await pool.run(
                    KEY, probe.run, producer_timeout_seconds=1, subscriber_deadline=None
                )
                == "payload"
            )
            assert probe.calls == 2 and pool.inflight_count == 0
        finally:
            probe.release_cleanup.set()
            subscriber.cancel()
            await asyncio.gather(subscriber, return_exceptions=True)
            await pool.aclose()

    asyncio.run(run())


def test_repeated_shutdown_cancellation_waits_for_resource_cleanup() -> None:
    """Keep shutdown cancellable after draining, without repeating producer cancel."""

    async def run() -> None:
        pool, probe = SingleFlight(), CleanupProbe()
        subscriber = asyncio.create_task(
            pool.run(
                KEY, probe.run, producer_timeout_seconds=1, subscriber_deadline=None
            )
        )
        closing = None
        try:
            await asyncio.wait_for(probe.started.wait(), 1)
            closing = asyncio.create_task(pool.aclose())
            await asyncio.wait_for(probe.cleanup_started.wait(), 1)
            for _ in range(2):
                closing.cancel()
                await asyncio.sleep(0)
            assert not closing.done() and not probe.cleanup_interrupted
            assert not probe.cleanup_finished and pool.inflight_count == 1
            with pytest.raises(SearchError) as caught:
                await pool.run(
                    KEY, probe.run, producer_timeout_seconds=1, subscriber_deadline=None
                )
            assert caught.value.code == "UPSTREAM_UNAVAILABLE" and probe.calls == 1

            probe.release_cleanup.set()
            with pytest.raises(asyncio.CancelledError):
                await closing
            with pytest.raises(asyncio.CancelledError):
                await subscriber
            assert probe.cleanup_finished and not probe.capacity.locked()
            assert pool.inflight_count == 0
            await pool.aclose()
        finally:
            probe.release_cleanup.set()
            tasks = [subscriber, *([closing] if closing is not None else [])]
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            await pool.aclose()

    asyncio.run(run())


def test_cancelled_lifespan_closes_http_client_after_async_cleanup(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Drain source work before HTTP close despite repeated shutdown cancellation."""

    async def run() -> None:
        probe = CleanupProbe()
        ready = asyncio.Event()
        close_observations: list[bool] = []
        subscribers: list[asyncio.Task[object]] = []
        searches: list[Search] = []

        async def respond(_: httpx.Request) -> httpx.Response:
            await probe.run(0)
            return httpx.Response(200, content=b'{"_msg":"page"}\n')

        class TrackedClient(httpx.AsyncClient):
            async def __aexit__(
                self,
                exc_type: type[BaseException] | None = None,
                exc_value: BaseException | None = None,
                traceback: TracebackType | None = None,
            ) -> None:
                close_observations.append(probe.cleanup_finished)
                await super().__aexit__(exc_type, exc_value, traceback)

        client = TrackedClient(
            base_url="http://synthetic", transport=httpx.MockTransport(respond)
        )
        monkeypatch.setattr(lifespan_manager, "_source_client", lambda _: client)
        monkeypatch.setattr(
            django_settings,
            "VUI_SOURCES",
            parse_sources(
                '[{"id":"synthetic","name":"Synthetic",'
                '"base_url":"http://synthetic","auth_kind":"none"}]'
            ),
        )

        async def serve() -> None:
            async with lifespan_manager.lifespan_manager() as state:
                search = state["search_registry"].select("synthetic")
                searches.append(search)
                subscribers.append(
                    cast(
                        asyncio.Task[object],
                        asyncio.create_task(
                            search.page(
                                SearchRequest("*", AbsoluteTimeRange(START, END), 1)
                            )
                        ),
                    )
                )
                await probe.started.wait()
                ready.set()
                await asyncio.Event().wait()

        serving = asyncio.create_task(serve())
        try:
            await asyncio.wait_for(ready.wait(), 1)
            serving.cancel()
            await asyncio.wait_for(probe.cleanup_started.wait(), 1)
            for _ in range(2):
                serving.cancel()
                await asyncio.sleep(0)
            assert not serving.done() and not probe.cleanup_interrupted
            assert not client.is_closed and close_observations == []
            assert searches[0]._singleflight.inflight_count == 1

            probe.release_cleanup.set()
            with pytest.raises(asyncio.CancelledError):
                await serving
            outcomes = await asyncio.gather(*subscribers, return_exceptions=True)
            assert all(
                isinstance(outcome, asyncio.CancelledError) for outcome in outcomes
            )
            assert close_observations == [True] and client.is_closed
            assert probe.cleanup_finished and not probe.capacity.locked()
            assert searches[0]._singleflight.inflight_count == 0
        finally:
            probe.release_cleanup.set()
            for task in (serving, *subscribers):
                task.cancel()
            await asyncio.gather(serving, *subscribers, return_exceptions=True)
            await client.aclose()

    asyncio.run(run())
