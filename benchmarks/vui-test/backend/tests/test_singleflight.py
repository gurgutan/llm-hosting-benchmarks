"""Prove source singleflight identity, cancellation, and bounded lifetime."""

import asyncio
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from time import perf_counter
from zoneinfo import ZoneInfo

import pytest

from modules.search.contracts import AggregateQuerySpec, HitsSpec, QuerySpec
from modules.search.errors import SearchError
from modules.search.singleflight import OperationKey, SingleFlight, SourceScope

START = datetime(2026, 10, 1, tzinfo=UTC)
END = START + timedelta(minutes=1)
SCOPE = SourceScope("source", "account", "project")
QUERY = QuerySpec("*", START, END, 101, 8, sort_field="_time")
HITS = HitsSpec("*", START, END, "1s", 8)
AGGREGATE = AggregateQuerySpec("* | stats count() as metric_0", START, END, 2, 6)
KEY = OperationKey.from_spec(SCOPE, QUERY)


@pytest.mark.parametrize("value", [None, True, 1.5, float("nan"), float("inf"), 0, -1])
def test_entry_budget_requires_a_positive_integer(value) -> None:
    """Reject values that could silently disable the finite producer cap."""
    with pytest.raises(ValueError, match="positive integer"):
        SingleFlight(value)


class Probe:
    """Hold a producer until explicitly released and observe cleanup."""

    def __init__(self, cleanup: asyncio.Event | None = None) -> None:
        self.started: asyncio.Queue[float] = asyncio.Queue()
        self.release = asyncio.Event()
        self.cleanup_started = asyncio.Event()
        self.cleanup = cleanup
        self.calls = 0
        self.active = 0
        self.cancelled = 0

    async def run(self, deadline: float) -> str:
        """Expose one active operation and its fixed absolute deadline."""
        self.calls += 1
        self.active += 1
        self.started.put_nowait(deadline)
        try:
            await self.release.wait()
            return "payload"
        except asyncio.CancelledError:
            self.cancelled += 1
            self.cleanup_started.set()
            if self.cleanup is not None:
                await self.cleanup.wait()
            raise
        finally:
            self.active -= 1


def subscribe(
    pool: SingleFlight,
    probe: Probe,
    key: OperationKey = KEY,
    *,
    budget: float = 1,
    deadline: float | None = None,
) -> asyncio.Task[str]:
    """Create an independently cancellable subscriber."""
    return asyncio.create_task(
        pool.run(
            key,
            probe.run,
            producer_timeout_seconds=budget,
            subscriber_deadline=deadline,
        )
    )


def test_shared_operation_excludes_request_id_and_has_no_completed_cache() -> None:
    """Share only unfinished domain payloads across request identities."""

    async def run() -> None:
        pool, probe = SingleFlight(), Probe()
        first = subscribe(pool, probe)
        await probe.started.get()
        other_key = OperationKey.from_spec(
            SCOPE,
            replace(
                QUERY,
                start=START.astimezone(ZoneInfo("Europe/Berlin")),
                end=END.astimezone(ZoneInfo("Europe/Berlin")),
                request_id="other",
                deadline=perf_counter() + 5,
            ),
        )
        second = subscribe(pool, probe, other_key)
        await asyncio.sleep(0)
        assert probe.calls == 1
        probe.release.set()
        assert await asyncio.gather(first, second) == ["payload", "payload"]
        assert pool.inflight_count == 0
        assert await subscribe(pool, probe) == "payload"
        assert probe.calls == 2
        assert pool.inflight_count == 0

    asyncio.run(run())


@pytest.mark.parametrize(
    "scope,base,changed",
    [
        (replace(SCOPE, source_id="other"), QUERY, QUERY),
        (replace(SCOPE, account_id="other"), QUERY, QUERY),
        (replace(SCOPE, project_id="other"), QUERY, QUERY),
        (SCOPE, QUERY, replace(QUERY, query="(*) AND (level:INFO)")),
        (SCOPE, QUERY, replace(QUERY, query='(*) AND (_stream_id:in("a"))')),
        (SCOPE, QUERY, replace(QUERY, start=START + timedelta(seconds=1))),
        (SCOPE, QUERY, replace(QUERY, end=END + timedelta(seconds=1))),
        (SCOPE, QUERY, replace(QUERY, limit=100)),
        (SCOPE, QUERY, replace(QUERY, offset=100)),
        (SCOPE, QUERY, replace(QUERY, sort_field="level")),
        (SCOPE, QUERY, replace(QUERY, sort_direction="ascending")),
        (SCOPE, QUERY, replace(QUERY, timeout_seconds=4)),
        (SCOPE, QUERY, HITS),
        (SCOPE, QUERY, AggregateQuerySpec("*", START, END, 101, 8)),
        (SCOPE, HITS, replace(HITS, query="level:ERROR")),
        (SCOPE, HITS, replace(HITS, step="5s")),
        (SCOPE, HITS, replace(HITS, timeout_seconds=4)),
        (SCOPE, AGGREGATE, replace(AGGREGATE, query="* | stats avg(latency)")),
        (SCOPE, AGGREGATE, replace(AGGREGATE, limit=None)),
        (SCOPE, AGGREGATE, replace(AGGREGATE, timeout_seconds=3)),
    ],
)
def test_different_effective_operations_never_share(
    scope: SourceScope,
    base: QuerySpec | HitsSpec | AggregateQuerySpec,
    changed: QuerySpec | HitsSpec | AggregateQuerySpec,
) -> None:
    """Keep source, tenant, operation, query, window, and cost parameters isolated."""

    async def run() -> None:
        pool, probe = SingleFlight(), Probe()
        first = subscribe(pool, probe, OperationKey.from_spec(SCOPE, base))
        second = subscribe(pool, probe, OperationKey.from_spec(scope, changed))
        await probe.started.get()
        await probe.started.get()
        assert probe.active == 2
        probe.release.set()
        await asyncio.gather(first, second)
        assert probe.calls == 2
        assert pool.inflight_count == 0

    asyncio.run(run())


def test_cancelling_first_subscriber_preserves_other_subscriber() -> None:
    """Do not let the initiating HTTP request own the shared producer."""

    async def run() -> None:
        pool, probe = SingleFlight(), Probe()
        first = subscribe(pool, probe)
        await probe.started.get()
        second = subscribe(pool, probe)
        await asyncio.sleep(0)
        first.cancel()
        with pytest.raises(asyncio.CancelledError):
            await first
        assert probe.active == 1
        assert probe.cancelled == 0
        assert not second.done()
        probe.release.set()
        assert await second == "payload"
        assert pool.inflight_count == 0

    asyncio.run(run())


def test_repeated_dst_wall_times_are_distinct_absolute_operations() -> None:
    """Distinguish the two instants of a repeated local clock hour."""

    async def run() -> None:
        pool, probe = SingleFlight(), Probe()
        zone = ZoneInfo("Europe/Berlin")
        start = datetime(2026, 10, 25, 2, 30, tzinfo=zone, fold=0)
        end = datetime(2026, 10, 25, 4, tzinfo=zone)
        first = subscribe(
            pool,
            probe,
            OperationKey.from_spec(SCOPE, replace(QUERY, start=start, end=end)),
        )
        second = subscribe(
            pool,
            probe,
            OperationKey.from_spec(
                SCOPE, replace(QUERY, start=start.replace(fold=1), end=end)
            ),
        )
        await probe.started.get()
        await probe.started.get()
        assert probe.active == 2
        probe.release.set()
        await asyncio.gather(first, second)
        assert probe.calls == 2
        assert pool.inflight_count == 0

    asyncio.run(run())


def test_short_first_subscriber_deadline_does_not_bound_producer() -> None:
    """Let a longer-lived subscriber use the configured producer budget."""

    async def run() -> None:
        pool, probe = SingleFlight(), Probe()
        early = perf_counter() + 0.03
        first = subscribe(pool, probe, budget=0.5, deadline=early)
        producer_deadline = await probe.started.get()
        second = subscribe(pool, probe, budget=0.5, deadline=perf_counter() + 0.5)
        with pytest.raises(TimeoutError):
            await first
        assert producer_deadline > early + 0.3
        assert probe.active == 1
        assert probe.cancelled == 0
        probe.release.set()
        assert await second == "payload"
        assert pool.inflight_count == 0

    asyncio.run(run())


def test_late_join_does_not_extend_fixed_producer_deadline() -> None:
    """Expire one producer despite a late subscriber requesting a larger budget."""

    async def run() -> None:
        pool, probe = SingleFlight(), Probe()
        first = subscribe(pool, probe, budget=0.06)
        original_deadline = await probe.started.get()
        await asyncio.sleep(0.02)
        second = subscribe(pool, probe, budget=10)
        outcomes = await asyncio.wait_for(
            asyncio.gather(first, second, return_exceptions=True), 0.5
        )
        assert all(isinstance(outcome, TimeoutError) for outcome in outcomes)
        assert perf_counter() >= original_deadline
        assert probe.calls == 1
        assert probe.cancelled == 1
        assert probe.active == 0
        assert pool.inflight_count == 0

    asyncio.run(run())


@pytest.mark.parametrize("expired", [False, True])
def test_late_join_cannot_duplicate_a_producer_during_cleanup(expired: bool) -> None:
    """Retain the key while cancelled transport still releases its resources."""

    async def run() -> None:
        cleanup = asyncio.Event()
        pool, probe = SingleFlight(), Probe(cleanup)
        first = subscribe(pool, probe, budget=0.03 if expired else 1)
        await probe.started.get()
        if not expired:
            first.cancel()
        await probe.cleanup_started.wait()
        if expired:
            with pytest.raises(TimeoutError):
                await subscribe(pool, probe)
        else:
            with pytest.raises(SearchError) as caught:
                await subscribe(pool, probe)
            assert caught.value.code == "UPSTREAM_OVERLOADED"
            assert caught.value.retryable
        assert probe.calls == 1
        assert pool.inflight_count == 1
        cleanup.set()
        outcome = (await asyncio.gather(first, return_exceptions=True))[0]
        assert isinstance(outcome, TimeoutError if expired else asyncio.CancelledError)
        assert pool.inflight_count == 0
        probe.release.set()
        assert await subscribe(pool, probe) == "payload"
        assert probe.calls == 2

    asyncio.run(run())


def test_cancelling_all_subscribers_drains_the_producer() -> None:
    """Release active capacity and allow a fresh operation after everyone leaves."""

    async def run() -> None:
        pool, probe = SingleFlight(), Probe()
        first = subscribe(pool, probe)
        await probe.started.get()
        second = subscribe(pool, probe)
        await asyncio.sleep(0)
        first.cancel()
        second.cancel()
        await asyncio.gather(first, second, return_exceptions=True)
        assert probe.cancelled == 1
        assert probe.active == 0
        assert pool.inflight_count == 0
        probe.release.set()
        assert await subscribe(pool, probe) == "payload"
        assert probe.calls == 2

    asyncio.run(run())


def test_entry_budget_allows_existing_join_and_rejects_new_key() -> None:
    """Keep deduplication bounded even when transport admission is disabled."""

    async def run() -> None:
        pool, probe = SingleFlight(max_entries=1), Probe()
        first = subscribe(pool, probe)
        await probe.started.get()
        second = subscribe(pool, probe)
        other = OperationKey.from_spec(SCOPE, replace(QUERY, query="level:ERROR"))
        with pytest.raises(SearchError) as caught:
            await subscribe(pool, probe, other)
        assert caught.value.code == "UPSTREAM_QUEUE_FULL"
        assert caught.value.retryable
        assert probe.calls == 1
        probe.release.set()
        await asyncio.gather(first, second)
        assert pool.inflight_count == 0
        assert await subscribe(pool, probe, other) == "payload"

    asyncio.run(run())


def test_producer_deadline_includes_admission_queue() -> None:
    """Do not reset the producer clock when a queue slot is acquired."""

    async def run() -> None:
        pool = SingleFlight()
        capacity = asyncio.Semaphore(0)
        queued = asyncio.Event()
        calls = 0

        async def operation(_: float) -> str:
            nonlocal calls
            queued.set()
            async with capacity:
                calls += 1
                return "payload"

        task = asyncio.create_task(
            pool.run(
                KEY, operation, producer_timeout_seconds=0.03, subscriber_deadline=None
            )
        )
        await queued.wait()
        with pytest.raises(TimeoutError):
            await task
        assert calls == 0
        assert pool.inflight_count == 0
        capacity.release()
        assert (
            await pool.run(
                KEY, operation, producer_timeout_seconds=1, subscriber_deadline=None
            )
            == "payload"
        )

    asyncio.run(run())


def test_shutdown_drains_producers_and_rejects_new_subscribers() -> None:
    """Cancel source work before its transport is closed, without orphan tasks."""

    async def run() -> None:
        pool, probe = SingleFlight(), Probe()
        first = subscribe(pool, probe)
        second = subscribe(pool, probe, OperationKey.from_spec(SCOPE, HITS))
        third = subscribe(pool, probe)
        await probe.started.get()
        await probe.started.get()
        await pool.aclose()
        outcomes = await asyncio.gather(first, second, third, return_exceptions=True)
        assert all(isinstance(outcome, asyncio.CancelledError) for outcome in outcomes)
        assert probe.active == 0
        assert pool.inflight_count == 0
        with pytest.raises(SearchError) as caught:
            await subscribe(pool, probe)
        assert caught.value.code == "UPSTREAM_UNAVAILABLE"
        await pool.aclose()

    asyncio.run(run())


def test_expired_subscriber_does_not_start_a_producer() -> None:
    """Reject a subscriber that has no remaining wait budget before admission."""

    async def run() -> None:
        pool, probe = SingleFlight(), Probe()
        with pytest.raises(TimeoutError):
            await subscribe(pool, probe, deadline=perf_counter() - 1)
        assert probe.calls == 0
        assert pool.inflight_count == 0

    asyncio.run(run())


@pytest.mark.parametrize("expired", [False, True])
def test_shutdown_waits_for_already_cancelled_producer_cleanup(expired: bool) -> None:
    """Do not send a second cancellation through transport cleanup."""

    async def run() -> None:
        cleanup = asyncio.Event()
        pool, probe = SingleFlight(), Probe(cleanup)
        first = subscribe(pool, probe, budget=0.03 if expired else 1)
        await probe.started.get()
        if not expired:
            first.cancel()
        await probe.cleanup_started.wait()
        closing = asyncio.create_task(pool.aclose())
        await asyncio.sleep(0)
        assert not closing.done()
        assert probe.active == 1
        cleanup.set()
        await closing
        with pytest.raises(TimeoutError if expired else asyncio.CancelledError):
            await first
        assert probe.active == 0
        assert pool.inflight_count == 0

    asyncio.run(run())


def test_failed_payload_is_shared_without_caching_the_failure() -> None:
    """Propagate one upstream failure independently and retry on the next call."""

    async def run() -> None:
        pool = SingleFlight()
        release = asyncio.Event()
        calls = 0

        async def fail(_: float) -> str:
            nonlocal calls
            calls += 1
            await release.wait()
            raise SearchError("UPSTREAM_UNAVAILABLE", "Source unavailable", True)

        async def request() -> str:
            return await pool.run(
                KEY, fail, producer_timeout_seconds=1, subscriber_deadline=None
            )

        tasks = [asyncio.create_task(request()) for _ in range(2)]
        await asyncio.sleep(0)
        release.set()
        outcomes = await asyncio.gather(*tasks, return_exceptions=True)
        assert all(isinstance(outcome, SearchError) for outcome in outcomes)
        assert calls == 1
        assert pool.inflight_count == 0
        with pytest.raises(SearchError):
            await request()
        assert calls == 2

    asyncio.run(run())
