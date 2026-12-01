"""Create process-scoped VictoriaLogs clients and search services."""

from contextlib import AsyncExitStack, asynccontextmanager

import httpx
from django.conf import settings
from lamb.exc import ImproperlyConfiguredError

from modules.search.aggregation.budgets import AggregationBudgets
from modules.search.registry import (
    ManagedSearchRegistry,
    SearchRegistration,
    SearchRegistry,
)
from modules.search.service import Search
from modules.search.singleflight import SourceScope
from modules.search.source_config import RuntimeConfig, environment_limits
from modules.search.source_schemas import SearchLimits
from modules.search.victorialogs.client import VictoriaLogsClient
from vui.settings import SourceConfig


@asynccontextmanager
async def lifespan_manager():
    """Attach source-scoped clients and services to the ASGI lifespan state."""
    _validate_database_settings()
    if settings.VUI_AUTH_ENABLED:
        registry = ManagedSearchRegistry(_managed_registry)
        try:
            yield {"managed_search_registry": registry}
        finally:
            await registry.aclose()
        return
    sources_config = settings.VUI_SOURCES
    if not sources_config:
        raise ImproperlyConfiguredError("Invalid VictoriaLogs source configuration")
    async with AsyncExitStack() as stack:
        registrations = []
        for source in sources_config:
            client = await stack.enter_async_context(_source_client(source))
            search = _create_search(client, source)
            stack.push_async_callback(search.aclose)
            registrations.append(
                SearchRegistration(
                    id=source.id,
                    name=source.name,
                    search=search,
                )
            )
        yield {"search_registry": SearchRegistry(tuple(registrations))}


@asynccontextmanager
async def _managed_registry(config: RuntimeConfig):
    limits = SearchLimits.model_validate(config.limits)
    async with AsyncExitStack() as stack:
        registrations = []
        for source in config.sources:
            client = await stack.enter_async_context(
                _source_client(source, limits.timeout_seconds)
            )
            search = _create_search(client, source, limits)
            stack.push_async_callback(search.aclose)
            registrations.append(SearchRegistration(source.id, source.name, search))
        yield SearchRegistry(
            tuple(registrations),
            empty_limits={
                "max_range_seconds": limits.max_query_range_seconds,
                "max_page_offset": limits.max_page_offset,
                "max_aggregation_buckets": limits.max_aggregation_buckets,
                "search_deadline_seconds": limits.search_deadline_seconds,
                "count_deadline_seconds": limits.count_deadline_seconds,
                "aggregate_deadline_seconds": limits.aggregate_deadline_seconds,
                **_aggregation_budgets(limits).public_limits(),
            },
        )


def _validate_database_settings() -> None:
    required = (
        settings.VUI_POSTGRES_HOST,
        settings.VUI_POSTGRES_NAME,
        settings.VUI_POSTGRES_USER,
        settings.VUI_POSTGRES_PASS,
    )
    if any(not value for value in required):
        raise ImproperlyConfiguredError("Invalid PostgreSQL configuration")


def _source_client(
    source: SourceConfig, timeout_seconds: int | None = None
) -> httpx.AsyncClient:
    auth = None
    if (
        source.auth_kind == "basic"
        and source.login is not None
        and source.password is not None
    ):
        auth = httpx.BasicAuth(source.login, source.password)
    return httpx.AsyncClient(
        base_url=str(source.base_url).rstrip("/"),
        auth=auth,
        timeout=settings.VUI_TIMEOUT_SECONDS
        if timeout_seconds is None
        else timeout_seconds,
        verify=settings.VUI_HTTPX_VERIFY,
    )


def _aggregation_budgets(limits: SearchLimits) -> AggregationBudgets:
    return AggregationBudgets(
        max_series=limits.aggregate_max_series,
        max_groups=limits.aggregate_max_groups,
        heavy_max_range_seconds=limits.heavy_aggregate_max_range_seconds,
        heavy_max_concurrent=limits.heavy_aggregate_max_concurrent,
        heavy_max_queued=limits.heavy_aggregate_max_queued,
    )


def _create_search(
    http_client: httpx.AsyncClient,
    source: SourceConfig,
    limits: SearchLimits | None = None,
) -> Search:
    limits = limits or SearchLimits.model_validate(environment_limits())
    client = VictoriaLogsClient(
        http_client,
        source.account_id,
        source.project_id,
        limits.max_response_bytes,
        256 * 1024,
        limits.max_concurrent,
        limits.max_queued,
        source_id=source.id,
        max_query_range_seconds=limits.max_query_range_seconds,
    )
    return Search(
        client,
        source_id=source.id,
        timeout_seconds=limits.timeout_seconds,
        max_range_seconds=limits.max_query_range_seconds,
        max_page_offset=limits.max_page_offset,
        max_aggregation_buckets=limits.max_aggregation_buckets,
        overall_timeout_seconds=limits.search_deadline_seconds,
        count_overall_timeout_seconds=limits.count_deadline_seconds,
        aggregate_overall_timeout_seconds=limits.aggregate_deadline_seconds,
        max_concurrent_aggregates=limits.max_concurrent_aggregates,
        aggregation_budgets=_aggregation_budgets(limits),
        source_scope=SourceScope(source.id, source.account_id, source.project_id),
    )
