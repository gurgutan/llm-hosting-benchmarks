"""Authenticate registered API routes and reject new routes by default."""

from inspect import markcoroutinefunction
from typing import cast

from django.conf import settings
from django.http import HttpRequest, HttpResponse
from lamb.utils import LambRequest
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from modules.auth.http import SESSION_HEADER, allowed_write, auth_error, session_changed
from modules.auth.sessions import ACCESS_COOKIE, Actor, actor_from_access

_PUBLIC_PATHS = frozenset(
    {
        "/api/v1/auth/session",
        "/api/v1/auth/login",
        "/api/v1/auth/refresh",
        "/api/v1/auth/logout",
        "/api/v1/auth/password",
        "/api/v1/version",
        "/api/v1/health/live",
        "/api/v1/health/ready",
    }
)
_PROTECTED_ROUTES = frozenset(
    {
        "auth-admin-access",
        "auth-own-access",
        "search-admin",
        "search:sources",
        "search:streams",
        "search:search",
        "search:search-page",
        "search:search-hits",
        "search:search-context",
        "search:search-fields",
        "search:search-field-values",
        "search:search-aggregate",
        "search:search-export",
        "workspace:catalogue",
        "workspace:detail",
        "workspace:access",
        "workspace:recipients",
    }
)
_SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})


def request_actor(request: HttpRequest) -> Actor | None:
    """Return the server-verified identity attached to this request."""
    actor = getattr(request, "vui_actor", None)
    return actor if isinstance(actor, Actor) else None


def _protected(request: HttpRequest) -> bool:
    return (
        settings.VUI_AUTH_ENABLED
        and request.path_info.startswith("/api/v1/")
        and request.path_info not in _PUBLIC_PATHS
    )


class AuthBoundaryMiddleware:
    """Provide a live actor only to explicitly registered protected routes."""

    sync_capable = False
    async_capable = True

    def __init__(self, get_response) -> None:
        """Wrap an asynchronous request handler."""
        self.get_response = get_response
        markcoroutinefunction(self)

    async def __call__(self, request: LambRequest) -> HttpResponse:
        """Prevent caching responses of authenticated operations."""
        response = await self.get_response(request)
        if _protected(request):
            response["Cache-Control"] = "no-store"
            actor = request_actor(request)
            if actor is not None:
                response[SESSION_HEADER] = str(actor.session_id)
        return response

    async def process_view(
        self, request: LambRequest, view, args, kwargs
    ) -> HttpResponse | None:
        """Require a live session and dispatch only known protected routes."""
        if not _protected(request):
            return None
        database = (request.lamb_db_session_map or {}).get("default")
        if database is None:
            return auth_error(503, "AUTH_UNAVAILABLE", "Хранилище доступа недоступно")
        try:
            actor = await actor_from_access(
                cast(AsyncSession, database),
                request.COOKIES.get(ACCESS_COOKIE),
            )
        except OSError, SQLAlchemyError:
            return auth_error(503, "AUTH_UNAVAILABLE", "Хранилище доступа недоступно")
        if actor is None:
            return auth_error(401, "AUTH_SESSION", "Сеанс недействителен")
        expected = request.headers.get(SESSION_HEADER)
        if expected is not None and expected != str(actor.session_id):
            return session_changed()
        match = request.resolver_match
        if match is None or match.view_name not in _PROTECTED_ROUTES:
            return auth_error(403, "AUTH_FORBIDDEN", "Действие недоступно")
        if request.method not in _SAFE_METHODS and not allowed_write(request):
            return auth_error(403, "AUTH_ORIGIN", "Запрос отклонён")
        request.__dict__["vui_actor"] = actor
        return None
