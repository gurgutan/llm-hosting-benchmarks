"""Exercise the local authentication HTTP contract without a database."""

from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from http.cookies import SimpleCookie
from unittest.mock import AsyncMock
from uuid import UUID

import pytest
from asgi_app import create_app
from django.conf import settings
from http_client import TestClient
from lamb.middleware import db as db_middleware
from sqlalchemy.exc import SQLAlchemyError

from modules.auth import middleware, sessions, views
from modules.auth.policy import Permission

WRITE = {"X-VUI-Request": "1"}
ORIGIN = "https://vui.example.test"


@pytest.fixture
def auth_client(monkeypatch):
    """Inject an isolated request-scoped database object and enabled auth."""
    db = object()

    @asynccontextmanager
    async def fake_db_context(**_kwargs):
        yield db

    monkeypatch.setattr(db_middleware, "lamb_db_context", fake_db_context)
    monkeypatch.setattr(settings, "VUI_AUTH_ENABLED", True, raising=False)
    monkeypatch.setattr(settings, "VUI_AUTH_COOKIE_SECURE", True, raising=False)
    monkeypatch.setattr(settings, "VUI_AUTH_ORIGIN", ORIGIN, raising=False)
    monkeypatch.setattr(views, "reserve_login_attempt", AsyncMock(return_value=None))
    return TestClient(create_app()), db


@pytest.fixture
def issued() -> sessions.IssuedSession:
    """Create a synthetic session and cookies for HTTP serialization tests."""
    actor = sessions.Actor(
        user_id=UUID("00000000-0000-0000-0000-000000000010"),
        session_id=UUID("00000000-0000-0000-0000-000000000020"),
        login="example",
        display_name="Example User",
        provider="local",
        permissions=frozenset({Permission.SEARCH_READ, Permission.WORKSPACE_READ}),
    )
    now = datetime.now(UTC)
    return sessions.IssuedSession(
        actor=actor,
        access="synthetic-access-token",
        refresh="synthetic-refresh-token",
        access_expires_at=now + timedelta(minutes=15),
        expires_at=now + timedelta(hours=12),
    )


def snapshot(actor: sessions.Actor) -> dict:
    """Return the expected public, credential-free session representation."""
    return {
        "enabled": True,
        "user": {
            "id": str(actor.user_id),
            "login": actor.login,
            "display_name": actor.display_name,
            "provider": actor.provider,
        },
        "session_id": str(actor.session_id),
        "permissions": ["search.read", "workspace.read"],
    }


def response_cookies(response) -> SimpleCookie:
    """Parse all Set-Cookie headers without collapsing separate cookies."""
    result = SimpleCookie()
    for header in response.headers.get_list("set-cookie"):
        result.load(header)
    return result


def assert_issued_cookies(response, issued: sessions.IssuedSession) -> None:
    """Check secure, HttpOnly, Strict cookies and their separate paths."""
    cookies = response_cookies(response)
    assert set(cookies) == {sessions.ACCESS_COOKIE, sessions.REFRESH_COOKIE}
    for name, expected_value, path in (
        (sessions.ACCESS_COOKIE, issued.access, "/api/v1"),
        (sessions.REFRESH_COOKIE, issued.refresh, "/api/v1/auth"),
    ):
        cookie = cookies[name]
        assert cookie.value == expected_value
        assert cookie["path"] == path
        assert cookie["httponly"]
        assert cookie["secure"]
        assert cookie["samesite"] == "Strict"
        assert int(cookie["max-age"]) > 0
        assert expected_value not in response.text


def test_session_discovery_in_disabled_and_enabled_modes(
    auth_client, issued, monkeypatch
) -> None:
    """Report disabled, anonymous, and authenticated session state."""
    client, db = auth_client
    resolve = AsyncMock(return_value=None)
    monkeypatch.setattr(sessions, "actor_from_access", resolve)
    monkeypatch.setattr(settings, "VUI_AUTH_ENABLED", False)
    disabled = client.get("/api/v1/auth/session")
    assert disabled.status_code == 200
    assert disabled.json() == {
        "enabled": False,
        "user": None,
        "session_id": None,
        "permissions": [],
    }
    resolve.assert_not_awaited()

    monkeypatch.setattr(settings, "VUI_AUTH_ENABLED", True)
    anonymous = client.get("/api/v1/auth/session")
    assert anonymous.status_code == 200
    assert anonymous.json() == {**disabled.json(), "enabled": True}
    assert anonymous.headers["cache-control"] == "no-store"

    resolve.return_value = issued.actor
    signed_in = client.get(
        "/api/v1/auth/session",
        headers={"Cookie": f"{sessions.ACCESS_COOKIE}={issued.access}"},
    )
    assert signed_in.status_code == 200
    assert signed_in.json() == snapshot(issued.actor)
    resolve.assert_awaited_with(db, issued.access)


def test_login_invalid_credentials_have_uniform_error(auth_client, monkeypatch) -> None:
    """Do not reveal which credential or account state caused login failure."""
    client, db = auth_client
    login = AsyncMock(return_value=None)
    monkeypatch.setattr(sessions, "login", login)
    responses = [
        client.post(
            "/api/v1/auth/login",
            headers=WRITE,
            json={"login": name, "password": "synthetic-password"},
        )
        for name in ("unknown-user", "blocked-user")
    ]
    assert [response.status_code for response in responses] == [401, 401]
    assert responses[0].json() == responses[1].json()
    assert all("synthetic-password" not in response.text for response in responses)
    assert all(
        name not in response.text
        for response in responses
        for name in ("unknown-user", "blocked-user")
    )
    login.assert_any_await(db, "unknown-user", "synthetic-password")
    login.assert_any_await(db, "blocked-user", "synthetic-password")


@pytest.mark.parametrize(
    "payload",
    [
        {
            "login": "example",
            "password": "synthetic-password",
            "extra": "secret-sentinel",
        },
        {"login": "", "password": "secret-sentinel"},
        {"login": "example", "password": "x" * 257},
    ],
)
def test_login_rejects_invalid_input_without_echo(
    auth_client, monkeypatch, payload
) -> None:
    """Reject extra or invalid fields before invoking the session service."""
    client, _ = auth_client
    login = AsyncMock()
    monkeypatch.setattr(sessions, "login", login)
    response = client.post("/api/v1/auth/login", headers=WRITE, json=payload)
    assert response.status_code == 400
    assert "secret-sentinel" not in response.text
    assert "synthetic-password" not in response.text
    login.assert_not_awaited()


@pytest.mark.parametrize("route", ["login", "refresh", "logout", "password"])
@pytest.mark.parametrize(
    "headers",
    [
        {},
        {"X-VUI-Request": "0"},
        {"X-VUI-Request": "1", "Origin": "https://other.example.test"},
    ],
)
def test_auth_writes_reject_missing_header_or_wrong_origin(
    auth_client, route, headers
) -> None:
    """Reject every state-changing auth endpoint before executing its handler."""
    client, _ = auth_client
    response = client.post(f"/api/v1/auth/{route}", headers=headers)
    assert response.status_code == 403
    assert response.json()["error_details"]["code"] == "AUTH_ORIGIN"


def test_auth_disabled_hides_write_routes(auth_client, monkeypatch) -> None:
    """Keep session discovery available while disabled auth writes return 404."""
    client, _ = auth_client
    monkeypatch.setattr(settings, "VUI_AUTH_ENABLED", False)
    for route in ("login", "refresh", "logout", "password"):
        assert client.post(f"/api/v1/auth/{route}", headers=WRITE).status_code == 404


def test_login_issues_scoped_secure_cookies(auth_client, issued, monkeypatch) -> None:
    """Return a session snapshot and never put opaque cookies in the body."""
    client, db = auth_client
    login = AsyncMock(return_value=issued)
    monkeypatch.setattr(sessions, "login", login)
    response = client.post(
        "/api/v1/auth/login",
        headers={**WRITE, "Origin": ORIGIN},
        json={"login": "example", "password": "synthetic-password"},
    )
    assert response.status_code == 200
    assert response.json() == snapshot(issued.actor)
    assert response.headers["cache-control"] == "no-store"
    assert_issued_cookies(response, issued)
    login.assert_awaited_once_with(db, "example", "synthetic-password")


def test_refresh_handles_invalid_and_valid_cookie(
    auth_client, issued, monkeypatch
) -> None:
    """Reject a missing refresh cookie and expose the rotated session."""
    client, db = auth_client
    refresh = AsyncMock(side_effect=[None, issued])
    monkeypatch.setattr(sessions, "refresh_session", refresh)
    missing = client.post("/api/v1/auth/refresh", headers=WRITE)
    assert missing.status_code == 401
    valid = client.post(
        "/api/v1/auth/refresh",
        headers={**WRITE, "Cookie": f"{sessions.REFRESH_COOKIE}=old-refresh"},
    )
    assert valid.status_code == 200
    assert valid.json() == snapshot(issued.actor)
    assert_issued_cookies(valid, issued)
    refresh.assert_any_await(db, None, None)
    refresh.assert_any_await(db, "old-refresh", None)


def test_logout_revokes_and_clears_both_cookie_paths(auth_client, monkeypatch) -> None:
    """Pass both cookies to revocation and clear their scoped browser values."""
    client, db = auth_client
    logout = AsyncMock()
    monkeypatch.setattr(sessions, "logout", logout)
    response = client.post(
        "/api/v1/auth/logout",
        headers={
            **WRITE,
            "Cookie": f"{sessions.ACCESS_COOKIE}=old-access; {sessions.REFRESH_COOKIE}=old-refresh",
        },
    )
    assert response.status_code == 204
    assert response.content == b""
    logout.assert_awaited_once_with(db, "old-access", "old-refresh", None)
    cookies = response_cookies(response)
    for name, path in (
        (sessions.ACCESS_COOKIE, "/api/v1"),
        (sessions.REFRESH_COOKIE, "/api/v1/auth"),
    ):
        assert cookies[name]["path"] == path
        assert cookies[name]["max-age"] == "0"


def test_password_requires_session_and_valid_current_password(
    auth_client, issued, monkeypatch
) -> None:
    """Reject invalid changes and revoke sessions on a successful change."""
    client, db = auth_client
    resolve = AsyncMock(return_value=None)
    change = AsyncMock(side_effect=[False, True])
    monkeypatch.setattr(sessions, "actor_from_access", resolve)
    monkeypatch.setattr(sessions, "change_password", change)
    payload = {"current_password": "old-secret", "new_password": "new-secret-is-long"}
    missing = client.post("/api/v1/auth/password", headers=WRITE, json=payload)
    assert missing.status_code == 401
    change.assert_not_awaited()

    resolve.return_value = issued.actor
    invalid = client.post(
        "/api/v1/auth/password",
        headers={**WRITE, "Cookie": f"{sessions.ACCESS_COOKIE}={issued.access}"},
        json={**payload, "new_password": "short"},
    )
    assert invalid.status_code == 400
    assert "old-secret" not in invalid.text
    change.assert_not_awaited()

    wrong = client.post(
        "/api/v1/auth/password",
        headers={**WRITE, "Cookie": f"{sessions.ACCESS_COOKIE}={issued.access}"},
        json=payload,
    )
    assert wrong.status_code == 400
    assert "old-secret" not in wrong.text
    success = client.post(
        "/api/v1/auth/password",
        headers={**WRITE, "Cookie": f"{sessions.ACCESS_COOKIE}={issued.access}"},
        json=payload,
    )
    assert success.status_code == 204
    assert success.content == b""
    change.assert_awaited_with(db, issued.actor, "old-secret", "new-secret-is-long")
    assert {name for name in response_cookies(success)} == {
        sessions.ACCESS_COOKIE,
        sessions.REFRESH_COOKIE,
    }


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", "/api/v1/sources"),
        ("GET", "/api/v1/streams"),
        ("POST", "/api/v1/search"),
        ("POST", "/api/v1/search/page"),
        ("POST", "/api/v1/search/hits"),
        ("POST", "/api/v1/search/context"),
        ("POST", "/api/v1/search/fields"),
        ("POST", "/api/v1/search/field-values"),
        ("POST", "/api/v1/search/aggregate"),
        ("POST", "/api/v1/search/export"),
        ("GET", "/api/v1/admin/access"),
        ("GET", "/api/v1/auth/access"),
        ("POST", "/api/v1/admin/search"),
        ("GET", "/api/v1/workspaces"),
        ("POST", "/api/v1/workspaces"),
        ("GET", "/api/v1/workspaces/00000000-0000-0000-0000-000000000001"),
        ("PUT", "/api/v1/workspaces/00000000-0000-0000-0000-000000000001"),
        ("DELETE", "/api/v1/workspaces/00000000-0000-0000-0000-000000000001"),
    ],
)
def test_protected_operations_require_the_current_session(
    auth_client, issued, monkeypatch, method, path
) -> None:
    """Reject missing sessions and requests from tabs of another session."""
    client, db = auth_client
    resolve = AsyncMock(return_value=None)
    monkeypatch.setattr(middleware, "actor_from_access", resolve)
    anonymous = client.request(method, path)
    assert anonymous.status_code == 401
    resolve.assert_awaited_with(db, None)
    resolve.return_value = issued.actor
    authenticated = client.request(
        method,
        path,
        headers={
            **WRITE,
            "Cookie": f"{sessions.ACCESS_COOKIE}={issued.access}",
            "X-VUI-Session": str(UUID(int=55)),
        },
    )
    assert authenticated.status_code == 409
    assert authenticated.json()["error_details"]["code"] == "AUTH_SESSION_CHANGED"
    assert authenticated.headers["Cache-Control"] == "no-store"
    resolve.assert_awaited_with(db, issued.access)


def test_login_rate_limit_does_not_check_the_password(auth_client, monkeypatch) -> None:
    """Return a shared Retry-After interval before a password check."""
    client, db = auth_client
    reserve = AsyncMock(return_value=19)
    verify = AsyncMock()
    monkeypatch.setattr(views, "reserve_login_attempt", reserve)
    monkeypatch.setattr(sessions, "login", verify)
    response = client.post(
        "/api/v1/auth/login",
        headers=WRITE,
        json={"login": "example", "password": "test"},
    )
    assert response.status_code == 429
    assert response.headers["Retry-After"] == "19"
    assert response.json()["error_details"]["code"] == "AUTH_RATE_LIMIT"
    reserve.assert_awaited_once_with(db, "example")
    verify.assert_not_awaited()


def test_auth_database_failure_is_sanitized(auth_client, monkeypatch) -> None:
    """Fail closed with a 503 and no database diagnostics."""
    client, _ = auth_client
    monkeypatch.setattr(
        sessions, "login", AsyncMock(side_effect=SQLAlchemyError("private-db-sentinel"))
    )
    response = client.post(
        "/api/v1/auth/login",
        headers=WRITE,
        json={"login": "example", "password": "synthetic-password"},
    )
    assert response.status_code == 503
    assert "private-db-sentinel" not in response.text
    assert "synthetic-password" not in response.text
