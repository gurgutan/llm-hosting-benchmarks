"""HTTP endpoints for local authentication and session management."""

import logging
from datetime import UTC, datetime
from typing import Annotated, ClassVar, cast

from django.conf import settings
from django.http import HttpRequest, HttpResponse, JsonResponse
from lamb.exc import InvalidBodyStructureError
from lamb.rest.decorators import a_rest_allowed_http_methods
from lamb.rest.rest_view import RestView
from pydantic import BaseModel, ConfigDict, StringConstraints, ValidationError
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from modules.auth import sessions
from modules.auth.http import (
    SESSION_HEADER,
    allowed_write,
    auth_error,
    auth_json,
    session_changed,
)
from modules.auth.login_limit import reserve_login_attempt
from modules.auth.middleware import request_actor

logger = logging.getLogger(__name__)
_ACCESS_PATH = "/api/v1"
_REFRESH_PATH = "/api/v1/auth"


class LoginInput(BaseModel):
    """Validate credentials without publishing validation input."""

    model_config = ConfigDict(strict=True, extra="forbid")
    login: Annotated[str, StringConstraints(min_length=1, max_length=128)]
    password: Annotated[str, StringConstraints(min_length=1, max_length=256)]


class PasswordInput(BaseModel):
    """Require the current password and a bounded replacement."""

    model_config = ConfigDict(strict=True, extra="forbid")
    current_password: Annotated[str, StringConstraints(min_length=1, max_length=256)]
    new_password: Annotated[str, StringConstraints(min_length=12, max_length=256)]


def _body[T: BaseModel](view: RestView, model: type[T]) -> T | None:
    try:
        return model.model_validate(view.parsed_body)
    except ValidationError, InvalidBodyStructureError, ValueError:
        return None


def _snapshot(enabled: bool, actor: sessions.Actor | None) -> JsonResponse:
    user = (
        None
        if actor is None
        else {
            "id": str(actor.user_id),
            "login": actor.login,
            "display_name": actor.display_name,
            "provider": actor.provider,
        }
    )
    response = auth_json(
        {
            "enabled": enabled,
            "user": user,
            "session_id": str(actor.session_id) if actor else None,
            "permissions": sorted(actor.permissions) if actor else [],
        }
    )
    if actor is not None:
        response[SESSION_HEADER] = str(actor.session_id)
    return response


def _issue(issued: sessions.IssuedSession) -> JsonResponse:
    response = _snapshot(True, issued.actor)
    now = datetime.now(UTC)
    for name, value, expiry, path in (
        (sessions.ACCESS_COOKIE, issued.access, issued.access_expires_at, _ACCESS_PATH),
        (sessions.REFRESH_COOKIE, issued.refresh, issued.expires_at, _REFRESH_PATH),
    ):
        response.set_cookie(
            name,
            value,
            max_age=max(0, int((expiry - now).total_seconds())),
            path=path,
            secure=settings.VUI_AUTH_COOKIE_SECURE,
            httponly=True,
            samesite="Strict",
        )
    return response


def _clear() -> HttpResponse:
    response = HttpResponse(status=204, headers={"Cache-Control": "no-store"})
    response.delete_cookie(sessions.ACCESS_COOKIE, path=_ACCESS_PATH, samesite="Strict")
    response.delete_cookie(
        sessions.REFRESH_COOKIE, path=_REFRESH_PATH, samesite="Strict"
    )
    return response


class AuthView(RestView):
    """Apply mode, origin, and sanitized database error handling."""

    allow_disabled: ClassVar[bool] = False

    @property
    def session_db(self) -> AsyncSession:
        """Return the request-scoped primary database session."""
        return cast(AsyncSession, self.db_session)

    async def dispatch(self, request: HttpRequest, *args, **kwargs):
        """Protect auth writes before parsing credentials."""
        if not settings.VUI_AUTH_ENABLED and not self.allow_disabled:
            return auth_error(404, "AUTH_DISABLED", "Локальный вход отключён")
        if request.method == "POST" and not allowed_write(request):
            return auth_error(403, "AUTH_ORIGIN", "Запрос входа отклонён")
        try:
            return await super().dispatch(request, *args, **kwargs)
        except sessions.SessionChangedError:
            return session_changed()
        except OSError, SQLAlchemyError:
            return auth_error(503, "AUTH_UNAVAILABLE", "Хранилище доступа недоступно")


@a_rest_allowed_http_methods(["GET"])
class SessionView(AuthView):
    """Report the enabled mode and live session, if any."""

    allow_disabled = True

    async def get(self, request: HttpRequest) -> JsonResponse:
        """Return the current session without disclosing cookie values."""
        enabled = settings.VUI_AUTH_ENABLED
        actor = (
            await sessions.actor_from_access(
                self.session_db, request.COOKIES.get(sessions.ACCESS_COOKIE)
            )
            if enabled
            else None
        )
        return _snapshot(enabled, actor)


@a_rest_allowed_http_methods(["GET"])
class OwnAccessView(AuthView):
    """Explain the current user's own roles and permissions."""

    async def get(self, request: HttpRequest) -> JsonResponse:
        """Return only the current user's direct and group role assignments."""
        actor = request_actor(request)
        if actor is None:
            return auth_error(401, "AUTH_SESSION", "Сеанс недействителен")
        return auth_json(await sessions.describe_access(self.session_db, actor.user_id))


@a_rest_allowed_http_methods(["POST"])
class LoginView(AuthView):
    """Create a local session using a verified password."""

    async def post(self, request: HttpRequest) -> JsonResponse:
        """Authenticate with a uniform failure response."""
        payload = _body(self, LoginInput)
        if payload is None:
            return auth_error(400, "AUTH_INPUT", "Некорректные данные входа")
        retry_after = await reserve_login_attempt(self.session_db, payload.login)
        if retry_after is not None:
            logger.info(
                "access audit action=login result=rate_limited subject=anonymous"
            )
            response = auth_error(429, "AUTH_RATE_LIMIT", "Слишком много попыток входа")
            response["Retry-After"] = str(retry_after)
            return response
        issued = await sessions.login(self.session_db, payload.login, payload.password)
        if issued is None:
            logger.info("access audit action=login result=denied subject=anonymous")
            return auth_error(401, "AUTH_CREDENTIALS", "Неверный логин или пароль")
        logger.info(
            "access audit action=login result=allowed subject=%s", issued.actor.user_id
        )
        return _issue(issued)


@a_rest_allowed_http_methods(["POST"])
class RefreshView(AuthView):
    """Rotate both cookies within the original session lifetime."""

    async def post(self, request: HttpRequest) -> JsonResponse:
        """Exchange a single-use refresh cookie."""
        issued = await sessions.refresh_session(
            self.session_db,
            request.COOKIES.get(sessions.REFRESH_COOKIE),
            request.headers.get(SESSION_HEADER),
        )
        if issued is None:
            return auth_error(401, "AUTH_SESSION", "Сеанс недействителен")
        return _issue(issued)


@a_rest_allowed_http_methods(["POST"])
class LogoutView(AuthView):
    """Revoke the current session and remove its cookies."""

    async def post(self, request: HttpRequest) -> HttpResponse:
        """Revoke either current cookie without extending the session."""
        await sessions.logout(
            self.session_db,
            request.COOKIES.get(sessions.ACCESS_COOKIE),
            request.COOKIES.get(sessions.REFRESH_COOKIE),
            request.headers.get(SESSION_HEADER),
        )
        return _clear()


@a_rest_allowed_http_methods(["POST"])
class PasswordView(AuthView):
    """Change a local password and revoke its account's sessions."""

    async def post(self, request: HttpRequest) -> HttpResponse:
        """Require an active session and the current password."""
        actor = await sessions.actor_from_access(
            self.session_db, request.COOKIES.get(sessions.ACCESS_COOKIE)
        )
        if actor is None:
            return auth_error(401, "AUTH_SESSION", "Сеанс недействителен")
        expected = request.headers.get(SESSION_HEADER)
        if expected is not None and expected != str(actor.session_id):
            return session_changed()
        payload = _body(self, PasswordInput)
        if payload is None:
            return auth_error(400, "AUTH_INPUT", "Некорректные данные пароля")
        if not await sessions.change_password(
            self.session_db, actor, payload.current_password, payload.new_password
        ):
            logger.info(
                "access audit action=password result=denied subject=%s", actor.user_id
            )
            return auth_error(400, "AUTH_PASSWORD", "Текущий пароль не подтверждён")
        logger.info(
            "access audit action=password result=allowed subject=%s", actor.user_id
        )
        return _clear()
