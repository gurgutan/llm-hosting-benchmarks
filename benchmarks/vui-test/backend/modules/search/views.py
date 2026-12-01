"""Lamb views for search and source endpoints."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any, ClassVar

from django.conf import settings
from lamb.exc import ApiError
from lamb.rest.decorators import a_rest_allowed_http_methods
from lamb.rest.rest_view import RestView
from lamb.utils import dpath_value
from sqlalchemy.exc import SQLAlchemyError

from modules.auth.http import auth_error
from modules.auth.middleware import request_actor
from modules.auth.policy import Action, has_permission
from modules.core.hints import response_payload
from modules.search.registry import (
    SearchRegistry,
    managed_registry_from_request,
    registry_from_request,
)
from modules.search.request_validation import parse_search_body
from modules.search.schemas import (
    AggregateBatchRequestInput,
    AggregateBatchSnapshotOutput,
    ContextRequestInput,
    ContextSnapshotOutput,
    FieldRequestInput,
    FieldSnapshotOutput,
    FieldValueRequestInput,
    FieldValueSnapshotOutput,
    SearchHitsRequestInput,
    SearchHitsSnapshotOutput,
    SearchPageRequestInput,
    SearchPageSnapshotOutput,
    SearchRequestInput,
    SearchSnapshotOutput,
)
from modules.search.service import Search
from modules.search.source_config import SourceConfigurationError, allowed_source_ids


class SourceAccessError(ApiError):
    """Report an unavailable source without revealing whether it exists."""

    _status_code = 404
    _app_error_code = 1001
    _message = "Выбранный источник недоступен"


class SearchAccessView(RestView):
    """Check the functional action before acquiring any source service."""

    action: ClassVar[Action] = Action.SEARCH_READ

    async def dispatch(self, request, *args, **kwargs):
        """Translate authorization and primary-storage failures to API errors."""
        if not settings.VUI_AUTH_ENABLED:
            return await super().dispatch(request, *args, **kwargs)
        actor = request_actor(request)
        if actor is None:
            return auth_error(401, "AUTH_SESSION", "Сеанс недействителен")
        if not has_permission(self.action, actor.permissions):
            return auth_error(403, "AUTH_FORBIDDEN", "Действие недоступно")
        try:
            return await super().dispatch(request, *args, **kwargs)
        except OSError, SQLAlchemyError, SourceConfigurationError:
            return auth_error(503, "AUTH_UNAVAILABLE", "Настройки поиска недоступны")

    @asynccontextmanager
    async def registry(
        self, request
    ) -> AsyncIterator[tuple[SearchRegistry, set[str] | None]]:
        """Resolve current sources and grants before an upstream operation."""
        if not settings.VUI_AUTH_ENABLED:
            yield registry_from_request(request), None
            return
        db = self.db_session
        async with managed_registry_from_request(request).use(db) as registry:
            allowed = await allowed_source_ids(db, request_actor(request))
            await db.rollback()
            yield registry, allowed


def _select_search(
    registry: SearchRegistry, allowed: set[str] | None, requested: str | None
) -> Search:
    if not settings.VUI_AUTH_ENABLED:
        return registry.select(requested)
    catalogue = registry.catalogue(allowed)
    source_id = requested or (catalogue[0][0] if catalogue else None)
    if source_id is None or not any(item[0] == source_id for item in catalogue):
        raise SourceAccessError
    return registry.select(source_id)


@a_rest_allowed_http_methods(["GET"])
class SourcesView(SearchAccessView):
    """Return the public source catalogue."""

    action = Action.SEARCH_CATALOG

    async def get(self, request):
        async with self.registry(request) as (registry, allowed):
            catalogue = registry.catalogue(allowed)
            return {
                "sources": [
                    {"id": source_id, "name": name} for source_id, name in catalogue
                ],
                "default_source_id": catalogue[0][0] if catalogue else None,
                "query_limits": registry.query_limits,
            }


@a_rest_allowed_http_methods(["GET"])
class StreamsView(SearchAccessView):
    """Discover native source streams."""

    async def get(self, request):
        source_id = dpath_value(request.GET, "source_id", str, default=None)
        async with self.registry(request) as (registry, allowed):
            result = await _select_search(registry, allowed, source_id).streams()
            return response_payload(result)


class SearchOperationView(SearchAccessView):
    """Dispatch one validated request to a Search operation."""

    input_model: ClassVar[Any]
    output_model: ClassVar[Any]
    operation: ClassVar[str]

    async def post(self, request):
        payload = parse_search_body(self, self.input_model)
        async with self.registry(request) as (registry, allowed):
            search = _select_search(registry, allowed, payload.source_id)
            snapshot = await getattr(search, self.operation)(payload.to_domain())
            return response_payload(self.output_model.from_domain(snapshot))


@a_rest_allowed_http_methods(["POST"])
class SearchView(SearchOperationView):
    """Execute one fixed-screen search."""

    input_model = SearchRequestInput
    output_model = SearchSnapshotOutput
    operation = "execute"


@a_rest_allowed_http_methods(["POST"])
class SearchExportView(SearchOperationView):
    """Read one bounded page for the explicit export action."""

    action = Action.SEARCH_EXPORT
    input_model = SearchRequestInput
    output_model = SearchSnapshotOutput
    operation = "execute"


@a_rest_allowed_http_methods(["POST"])
class SearchPageView(SearchOperationView):
    """Load one sorted event page without a count dependency."""

    input_model = SearchPageRequestInput
    output_model = SearchPageSnapshotOutput
    operation = "page"


@a_rest_allowed_http_methods(["POST"])
class SearchHitsView(SearchOperationView):
    """Count the independently requested absolute search scope."""

    input_model = SearchHitsRequestInput
    output_model = SearchHitsSnapshotOutput
    operation = "hits"


@a_rest_allowed_http_methods(["POST"])
class ContextView(SearchOperationView):
    """Load events around one selected event."""

    input_model = ContextRequestInput
    output_model = ContextSnapshotOutput
    operation = "context"


@a_rest_allowed_http_methods(["POST"])
class FieldsView(SearchOperationView):
    """Load bounded field names."""

    input_model = FieldRequestInput
    output_model = FieldSnapshotOutput
    operation = "fields"


@a_rest_allowed_http_methods(["POST"])
class FieldValuesView(SearchOperationView):
    """Load bounded values for one field."""

    input_model = FieldValueRequestInput
    output_model = FieldValueSnapshotOutput
    operation = "field_values"


@a_rest_allowed_http_methods(["POST"])
class AggregateView(SearchOperationView):
    """Execute one bounded aggregate batch."""

    input_model = AggregateBatchRequestInput
    output_model = AggregateBatchSnapshotOutput
    operation = "aggregate"
