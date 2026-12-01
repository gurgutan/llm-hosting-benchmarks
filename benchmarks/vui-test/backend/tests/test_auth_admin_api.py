"""Contract checks for permission-separated RBAC administration."""

from contextlib import asynccontextmanager
from unittest.mock import AsyncMock
from uuid import UUID

import pytest
from asgi_app import create_app
from django.conf import settings
from http_client import TestClient
from lamb.middleware import db as db_middleware

from modules.auth import admin, middleware, sessions
from modules.auth.policy import Action, Permission


@pytest.fixture
def admin_client(monkeypatch):
    """Provide an authenticated request with an isolated database stub."""
    database = object()

    @asynccontextmanager
    async def fake_db_context(**_kwargs):
        yield database

    actor = sessions.Actor(
        user_id=UUID("00000000-0000-0000-0000-000000000010"),
        session_id=UUID("00000000-0000-0000-0000-000000000020"),
        login="synthetic",
        display_name="Synthetic",
        provider="local",
        permissions=frozenset({Permission.USER_MANAGE}),
    )
    monkeypatch.setattr(db_middleware, "lamb_db_context", fake_db_context)
    monkeypatch.setattr(settings, "VUI_AUTH_ENABLED", True, raising=False)
    monkeypatch.setattr(
        settings, "VUI_AUTH_ORIGIN", "https://vui.example.test", raising=False
    )
    monkeypatch.setattr(middleware, "actor_from_access", AsyncMock(return_value=actor))
    return TestClient(create_app()), database, actor


def test_snapshot_and_mutation_http_contract(admin_client, monkeypatch):
    """Expose stable JSON and pass the verified actor without echoing a password."""
    client, database, actor = admin_client
    snapshot = {"users": [], "groups": [], "roles": [], "permissions": []}
    monkeypatch.setattr(admin, "snapshot", AsyncMock(return_value=snapshot))
    mutate = AsyncMock(return_value={"id": str(actor.user_id), "revision": 1})
    monkeypatch.setattr(admin, "mutate", mutate)
    response = client.get("/api/v1/admin/access")
    assert response.status_code == 200
    assert response.json() == snapshot
    assert response.headers["cache-control"] == "no-store"

    password = "synthetic-secret-password"
    response = client.post(
        "/api/v1/admin/access",
        headers={"X-VUI-Request": "1", "Origin": "https://vui.example.test"},
        json={
            "entity": "user",
            "operation": "create",
            "payload": {"login": "new", "display_name": "New", "password": password},
        },
    )
    assert response.status_code == 200
    assert response.json() == {"id": str(actor.user_id), "revision": 1}
    assert password not in response.text
    assert mutate.await_args is not None
    assert mutate.await_args.args[:2] == (database, actor)


def test_admin_http_denies_unregistered_request_and_sanitizes_input(
    admin_client, monkeypatch, caplog
):
    """Require CSRF protection and never include rejected fields in errors or logs."""
    client, _database, _actor = admin_client
    mutate = AsyncMock()
    monkeypatch.setattr(admin, "mutate", mutate)
    body = {
        "entity": "user",
        "operation": "create",
        "payload": {},
        "unexpected": "synthetic-secret-sentinel",
    }
    missing_header = client.post("/api/v1/admin/access", json=body)
    assert missing_header.status_code == 403
    response = client.post(
        "/api/v1/admin/access", headers={"X-VUI-Request": "1"}, json=body
    )
    assert response.status_code == 400
    assert response.json()["error_details"]["code"] == "ACCESS_INPUT"
    assert "synthetic-secret-sentinel" not in response.text
    assert "synthetic-secret-sentinel" not in caplog.text
    mutate.assert_not_awaited()


@pytest.mark.parametrize(
    ("entity", "operation", "action"),
    [
        ("user", "create", Action.USER_MANAGE),
        ("user", "update", Action.USER_MANAGE),
        ("user", "reset_password", Action.USER_MANAGE),
        ("group", "set_members", Action.GROUP_MANAGE),
        ("group", "delete", Action.GROUP_MANAGE),
        ("role", "create", Action.ROLE_MANAGE),
        ("role", "delete", Action.ROLE_MANAGE),
        ("user", "set_roles", Action.ASSIGNMENT_MANAGE),
        ("group", "set_roles", Action.ASSIGNMENT_MANAGE),
    ],
)
def test_command_action_registry(entity, operation, action):
    """Require the independent action registered for every command kind."""
    assert admin._ACTIONS[(entity, operation)] == action


@pytest.mark.parametrize(
    "body",
    [
        {"entity": "user", "operation": "create", "revision": 1, "payload": {}},
        {"entity": "user", "operation": "update", "payload": {}},
        {
            "entity": "group",
            "operation": "set_roles",
            "id": "bad",
            "revision": 0,
            "payload": {},
        },
        {"entity": "other", "operation": "create", "payload": {}},
    ],
)
def test_invalid_envelope_is_rejected(admin_client, body):
    """Reject malformed commands before reaching storage."""
    client, _, _ = admin_client
    response = client.post(
        "/api/v1/admin/access", headers={"X-VUI-Request": "1"}, json=body
    )
    assert response.status_code == 400
    assert response.json()["error_details"]["code"] == "ACCESS_INPUT"
