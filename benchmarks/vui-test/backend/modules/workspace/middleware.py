"""Workspace catalogue response middleware."""

from lamb.middleware.base import LambMiddlewareMixin

MAX_WORKSPACE_BYTES = 1024 * 1024


class WorkspaceCacheMiddleware(LambMiddlewareMixin):
    """Prevent caches from retaining shared workspace configurations."""

    def after_response(self, request, response):
        if request.path.startswith("/api/v1/workspaces"):
            response["Cache-Control"] = "no-store"
        return response
