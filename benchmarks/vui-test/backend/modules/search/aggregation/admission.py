"""Bound heavy aggregation lifetime and queue independently of other work."""

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from time import perf_counter

from modules.search.errors import SearchError


class HeavyAdmission:
    """Own a finite semaphore and queue for one source and backend process."""

    def __init__(self, concurrent: int, queued: int) -> None:
        self._capacity = asyncio.Semaphore(concurrent)
        self._max_queued = queued
        self._waiting = 0

    @asynccontextmanager
    async def reserve(self, deadline: float) -> AsyncIterator[None]:
        """Admit heavy work under its existing absolute deadline."""
        if self._capacity.locked() and self._waiting >= self._max_queued:
            raise SearchError(
                "AGGREGATION_BUSY",
                "Heavy aggregation queue is full. Retry after other widgets finish.",
                True,
            )
        self._waiting += 1
        try:
            async with asyncio.timeout(max(0, deadline - perf_counter())):
                await self._capacity.acquire()
        finally:
            self._waiting -= 1
        try:
            yield
        finally:
            self._capacity.release()
