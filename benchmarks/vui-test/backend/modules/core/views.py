"""Lamb views for process health and metrics endpoints."""

from django.conf import settings
from django.http import HttpResponse, JsonResponse
from lamb.rest.decorators import a_rest_allowed_http_methods
from lamb.rest.rest_view import RestView
from sqlalchemy.exc import SQLAlchemyError

from modules.core.hints import response_payload
from modules.core.observability import render_metrics
from modules.core.schemas import BuildVersionOutput
from modules.core.utils import database_ready
from modules.search.registry import managed_registry_from_request, registry_from_request
from modules.search.source_config import SourceConfigurationError
from vui import __version__


@a_rest_allowed_http_methods(["GET"])
class BuildVersionView(RestView):
    """Report the release version of the running backend component."""

    async def get(self, request):
        return JsonResponse(
            response_payload(BuildVersionOutput(backend_version=__version__)),
            headers={"Cache-Control": "no-store"},
        )


@a_rest_allowed_http_methods(["GET"])
class LiveView(RestView):
    """Report process liveness."""

    async def get(self, request):
        return {"status": "ok"}


@a_rest_allowed_http_methods(["GET"])
class ReadyView(RestView):
    """Report source registry and database readiness."""

    async def get(self, request):
        if await database_ready(self.db_session):
            if not settings.VUI_AUTH_ENABLED:
                if registry_from_request(request).configured:
                    return {"status": "ready"}
            else:
                try:
                    async with managed_registry_from_request(request).use(
                        self.db_session
                    ):
                        return {"status": "ready"}
                except OSError, SQLAlchemyError, SourceConfigurationError:
                    pass
        return HttpResponse(
            '{"status":"not_ready"}', status=503, content_type="application/json"
        )


@a_rest_allowed_http_methods(["GET"])
class MetricsView(RestView):
    """Expose process-local Prometheus metrics."""

    async def get(self, request):
        content, media_type = render_metrics()
        return HttpResponse(content, content_type=media_type)
