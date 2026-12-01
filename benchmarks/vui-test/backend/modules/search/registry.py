"""Process-scoped search services and versioned registry replacement."""

from asyncio import Lock
from collections.abc import AsyncIterator, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from dataclasses import dataclass
from typing import Protocol

from lamb.exc import ImproperlyConfiguredError
from sqlalchemy.ext.asyncio import AsyncSession

from modules.search.aggregation.budgets import AggregationBudgets
from modules.search.aggregation.intervals import DEFAULT_MAX_BUCKETS
from modules.search.errors import SourceNotFoundError
from modules.search.service import Search
from modules.search.source_config import (
    RuntimeConfig,
    SourceConfigurationError,
    load_runtime,
    runtime_revision,
)

_STATE_KEY = "search_registry"
_MANAGED_STATE_KEY = "managed_search_registry"


class StatefulRequest(Protocol):
    """Describe the lifespan state exposed on an ASGI request."""

    state: dict[str, object]


@dataclass(frozen=True, slots=True)
class SearchRegistration:
    """Bind one public source identity to its search service."""

    id: str
    name: str
    search: Search


class SearchRegistry:
    """Own source discovery and search-service selection."""

    def __init__(
        self,
        registrations: tuple[SearchRegistration, ...],
        *,
        empty_limits: dict[str, float | int] | None = None,
    ) -> None:
        self._registrations = registrations
        self._by_id = {registration.id: registration for registration in registrations}
        self._empty_limits = empty_limits
        if len(self._by_id) != len(registrations):
            raise ImproperlyConfiguredError("Duplicate search source id")

    @property
    def configured(self) -> bool:
        """Return whether at least one source is available."""
        return bool(self._registrations)

    @property
    def default_source_id(self) -> str:
        """Return the first configured public source id."""
        if not self._registrations:
            raise ImproperlyConfiguredError("Search sources are not configured")
        return self._registrations[0].id

    def catalogue(
        self, allowed_ids: set[str] | None = None
    ) -> tuple[tuple[str, str], ...]:
        """Return public source ids and display names in configured order."""
        return tuple(
            (registration.id, registration.name)
            for registration in self._registrations
            if allowed_ids is None or registration.id in allowed_ids
        )

    @property
    def query_limits(self) -> dict[str, float | int]:
        """Return the process-owned limits shared by configured sources."""
        if not self._registrations:
            return self._empty_limits or {
                "max_range_seconds": 345600,
                "max_page_offset": 9900,
                "max_aggregation_buckets": DEFAULT_MAX_BUCKETS,
                **AggregationBudgets().public_limits(),
                "search_deadline_seconds": 10,
                "count_deadline_seconds": 6,
                "aggregate_deadline_seconds": 8,
            }
        return self._registrations[0].search.query_limits

    def select(self, source_id: str | None) -> Search:
        """Select the default or explicitly requested search service."""
        selected_id = source_id or self.default_source_id
        try:
            return self._by_id[selected_id].search
        except KeyError:
            raise SourceNotFoundError from None


def registry_from_request(request: StatefulRequest) -> SearchRegistry:
    """Return the typed search dependency attached by the lifespan manager."""
    registry = request.state.get(_STATE_KEY)
    if not isinstance(registry, SearchRegistry):
        raise ImproperlyConfiguredError("Search registry is unavailable")
    return registry


@dataclass(slots=True)
class RegistryVersion:
    """Keep a registry alive until all operations using it have finished."""

    revision: int
    registry: SearchRegistry
    context: AbstractAsyncContextManager[SearchRegistry]
    users: int = 0


class ManagedSearchRegistry:
    """Open a new registry on the first request observing a primary revision."""

    def __init__(
        self,
        open_registry: Callable[
            [RuntimeConfig], AbstractAsyncContextManager[SearchRegistry]
        ],
    ) -> None:
        self._open_registry = open_registry
        self._lock = Lock()
        self._current: RegistryVersion | None = None

    @asynccontextmanager
    async def use(self, db: AsyncSession) -> AsyncIterator[SearchRegistry]:
        """Pin the current generation for one request and release it on exit."""
        retired = None
        async with self._lock:
            revision = await runtime_revision(db)
            if revision is None:
                raise SourceConfigurationError("Search configuration is not activated")
            version = self._current
            if version is None or version.revision != revision:
                config = await load_runtime(db)
                context = self._open_registry(config)
                registry = await context.__aenter__()
                if version is not None and version.users == 0:
                    retired = version
                version = RegistryVersion(config.revision, registry, context)
                self._current = version
            version.users += 1
        try:
            if retired is not None:
                await retired.context.__aexit__(None, None, None)
            yield version.registry
        finally:
            async with self._lock:
                version.users -= 1
                close = version.users == 0 and version is not self._current
            if close:
                await version.context.__aexit__(None, None, None)

    async def aclose(self) -> None:
        """Close the current generation at the end of the ASGI lifespan."""
        async with self._lock:
            version, self._current = self._current, None
            close = version is not None and version.users == 0
        if version is not None and close:
            await version.context.__aexit__(None, None, None)


def managed_registry_from_request(request: StatefulRequest) -> ManagedSearchRegistry:
    """Return the enabled-mode registry manager from ASGI lifespan state."""
    registry = request.state.get(_MANAGED_STATE_KEY)
    if not isinstance(registry, ManagedSearchRegistry):
        raise SourceConfigurationError("Managed search registry is unavailable")
    return registry
