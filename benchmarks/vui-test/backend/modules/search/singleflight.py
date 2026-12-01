"""Share bounded unfinished source operations without caching their results."""

import asyncio
import math
from collections.abc import Awaitable, Callable, Iterable
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from time import perf_counter
from typing import Literal, cast

from modules.core.deadline_context import deadline_context
from modules.search.contracts import AggregateQuerySpec, HitsSpec, QuerySpec
from modules.search.errors import SearchError


class ProducerTimeoutError(TimeoutError):
    """Distinguish a shared producer's expiration from subscriber timeout."""


@dataclass(frozen=True, slots=True)
class SourceScope:
    """Identify one configured source and its tenant boundary."""

    source_id: str
    account_id: str | None = None
    project_id: str | None = None


@dataclass(frozen=True, slots=True)
class OperationKey:
    """Keep exact source semantics while excluding subscriber identity."""

    scope: SourceScope
    operation: Literal["query", "hits", "aggregate"]
    spec: QuerySpec | HitsSpec | AggregateQuerySpec

    @classmethod
    def from_spec(
        cls, scope: SourceScope, spec: QuerySpec | HitsSpec | AggregateQuerySpec
    ) -> OperationKey:
        """Include every execution parameter except request ID and deadline."""
        operation: Literal["query", "hits", "aggregate"]
        if isinstance(spec, QuerySpec):
            operation = "query"
        elif isinstance(spec, HitsSpec):
            operation = "hits"
        else:
            operation = "aggregate"
        return cls(
            scope,
            operation,
            replace(
                spec,
                start=_absolute_time(spec.start),
                end=_absolute_time(spec.end),
                deadline=None,
                request_id=None,
            ),
        )


@dataclass(slots=True)
class _Deadline:
    """Keep a fixed producer deadline and its independently disarmable timer."""

    when: float
    timeout: asyncio.Timeout | None = None

    def disarm(self) -> None:
        """Stop the timer before cancellation begins asynchronous cleanup."""
        if self.timeout is not None and not self.timeout.expired():
            self.timeout.reschedule(None)


@dataclass(slots=True)
class _Flight:
    task: asyncio.Task[object]
    deadline: _Deadline
    subscribers: int = 0
    retiring: bool = False


class SingleFlight:
    """Own one producer per active key in a source's worker event loop."""

    def __init__(self, max_entries: int = 64) -> None:
        if (
            isinstance(max_entries, bool)
            or not isinstance(max_entries, int)
            or max_entries <= 0
        ):
            raise ValueError("max_entries must be a positive integer")
        self._max_entries = max_entries
        self._entries: dict[OperationKey, _Flight] = {}
        self._closed = False

    @property
    def inflight_count(self) -> int:
        """Return retained producers, including cancellation cleanup."""
        return len(self._entries)

    async def run[T](
        self,
        key: OperationKey,
        operation: Callable[[float], Awaitable[T]],
        *,
        producer_timeout_seconds: float,
        subscriber_deadline: float | None,
    ) -> T:
        """Join an unfinished producer with an independently cancellable wait."""
        if self._closed:
            raise SearchError("UPSTREAM_UNAVAILABLE", "Source is shutting down", True)
        if not math.isfinite(producer_timeout_seconds) or producer_timeout_seconds <= 0:
            raise ValueError("producer_timeout_seconds must be positive and finite")
        remaining = _subscriber_remaining(subscriber_deadline)
        flight = self._join(key, operation, producer_timeout_seconds)
        flight.subscribers += 1
        try:
            async with asyncio.timeout(remaining):
                return cast(T, await asyncio.shield(flight.task))
        finally:
            flight.subscribers -= 1
            if flight.subscribers == 0 and not flight.task.done():
                _retire(flight)
                await _drain((flight.task,))

    def _join(
        self,
        key: OperationKey,
        operation: Callable[[float], Awaitable[object]],
        producer_timeout_seconds: float,
    ) -> _Flight:
        flight = self._entries.get(key)
        if flight is not None and flight.task.done():
            self._finished(key, flight)
            flight = None
        if flight is not None:
            if flight.deadline.when <= perf_counter():
                raise ProducerTimeoutError
            if flight.retiring:
                raise SearchError(
                    "UPSTREAM_OVERLOADED",
                    "Matching source operation is finishing; retry the request",
                    True,
                )
            return flight
        if len(self._entries) >= self._max_entries:
            raise SearchError(
                "UPSTREAM_QUEUE_FULL", "Source operation capacity is full", True
            )
        deadline = _Deadline(perf_counter() + producer_timeout_seconds)
        flight = _Flight(asyncio.create_task(_produce(operation, deadline)), deadline)
        self._entries[key] = flight
        flight.task.add_done_callback(lambda _: self._finished(key, flight))
        return flight

    def _finished(self, key: OperationKey, flight: _Flight) -> None:
        """Remove only this producer and consume orphaned exceptions."""
        if self._entries.get(key) is flight:
            del self._entries[key]
        if not flight.task.cancelled():
            flight.task.exception()

    async def aclose(self) -> None:
        """Stop producers before the source transport is closed."""
        self._closed = True
        flights = tuple(self._entries.values())
        for flight in flights:
            _retire(flight)
        try:
            await _drain(flight.task for flight in flights)
        finally:
            self._entries.clear()


def _retire(flight: _Flight) -> None:
    """Cancel once so shutdown does not interrupt transport cancellation cleanup."""
    if not flight.retiring and not flight.task.done():
        flight.retiring = True
        flight.deadline.disarm()
        if not flight.task.cancelling():
            flight.task.cancel()


async def _produce(
    operation: Callable[[float], Awaitable[object]], deadline: _Deadline
) -> object:
    """Bound the entire producer, including all admission queues."""
    try:
        async with asyncio.timeout(max(0, deadline.when - perf_counter())) as timeout:
            deadline.timeout = timeout
            with deadline_context(timeout.expired):
                return await operation(deadline.when)
    except TimeoutError:
        raise ProducerTimeoutError from None
    finally:
        deadline.timeout = None


async def _drain(tasks: Iterable[asyncio.Task[object]]) -> None:
    """Defer caller cancellation until producer cleanup finishes."""
    pending = asyncio.gather(*tasks, return_exceptions=True)
    cancelled: asyncio.CancelledError | None = None
    while not pending.done():
        try:
            await asyncio.shield(pending)
        except asyncio.CancelledError as error:
            cancelled = error
    if cancelled is not None:
        raise cancelled


def _subscriber_remaining(deadline: float | None) -> float | None:
    if deadline is None:
        return None
    remaining = deadline - perf_counter()
    if not math.isfinite(remaining) or remaining <= 0:
        raise TimeoutError
    return remaining


def _absolute_time(value: datetime) -> datetime:
    """Preserve absolute instants across repeated wall times in a DST fold."""
    if value.tzinfo is None or value.utcoffset() is None:
        raise ValueError("operation keys require timezone-aware boundaries")
    return value.astimezone(UTC)
