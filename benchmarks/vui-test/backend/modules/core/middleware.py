"""Application middleware declared by Django settings."""

from time import perf_counter

from lamb.middleware.base import LambMiddlewareMixin

from modules.core.observability import observe_http

_METRIC_PATHS = frozenset(
    {
        "/api/v1/version",
        "/api/v1/health/live",
        "/api/v1/health/ready",
        "/api/v1/sources",
        "/api/v1/streams",
        "/api/v1/search",
        "/api/v1/search/page",
        "/api/v1/search/hits",
        "/api/v1/search/context",
        "/api/v1/search/fields",
        "/api/v1/search/field-values",
        "/api/v1/search/aggregate",
        "/api/v1/workspaces",
        "/metrics",
    }
)


def _metric_path(path: str) -> str:
    """Collapse dynamic workspace identifiers into one bounded route label."""
    prefix = "/api/v1/workspaces/"
    if path.startswith(prefix):
        return f"{prefix}{{identifier}}"
    return path if path in _METRIC_PATHS else "unknown"


class HttpMetricsMiddleware(LambMiddlewareMixin):
    """Record Django HTTP status and duration with bounded labels."""

    def before_request(self, request) -> None:
        request.vui_metrics_started = perf_counter()

    def after_response(self, request, response):
        observe_http(
            request.method,
            _metric_path(request.path),
            response.status_code,
            request.vui_metrics_started,
        )
        return response
