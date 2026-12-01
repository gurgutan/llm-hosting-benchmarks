"""Check source credentials and administrative input without PostgreSQL."""

import logging
from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from asgi_app import create_app
from cryptography.fernet import Fernet
from django.conf import settings
from django.urls import path
from http_client import TestClient
from lamb.middleware import db as db_middleware
from pydantic import ValidationError
from sqlalchemy.exc import SQLAlchemyError

from modules.auth import middleware
from modules.auth.policy import Permission
from modules.auth.sessions import Actor
from modules.search import source_admin
from modules.search.source_admin import _new_source, _update_source
from modules.search.source_config import SourceConfigurationError, decrypt_secret
from modules.search.source_schemas import AdminMutation, SourceCreate, SourceUpdate

urlpatterns = [
    path("api/v1/admin/search", source_admin.SourceAdminView, name="search-admin")
]


def test_encrypted_credentials_survive_updates_and_wrong_key(monkeypatch) -> None:
    """Store neither login nor password in plaintext and never destroy old secrets."""
    key = Fernet.generate_key().decode("ascii")
    monkeypatch.setattr(settings, "VUI_AUTH_SECRET_KEY", key, raising=False)
    source = _new_source(
        SourceCreate(
            name="Synthetic",
            base_url="https://source.test",
            auth_kind="basic",
            login="sample-login",
            password="sample-password",
        )
    )
    assert source.login_secret is not None and "sample-login" not in source.login_secret
    assert (
        source.password_secret is not None
        and "sample-password" not in source.password_secret
    )
    original = source.login_secret, source.password_secret
    _update_source(source, SourceUpdate(name="Renamed", password=""))
    assert (source.login_secret, source.password_secret) == original
    monkeypatch.setattr(
        settings, "VUI_AUTH_SECRET_KEY", Fernet.generate_key().decode("ascii")
    )
    with pytest.raises(SourceConfigurationError, match="Cannot decrypt"):
        _update_source(source, SourceUpdate(password="replacement"))
    assert (source.login_secret, source.password_secret) == original
    monkeypatch.setattr(settings, "VUI_AUTH_SECRET_KEY", key)
    assert decrypt_secret(source.login_secret) == "sample-login"
    assert decrypt_secret(source.password_secret) == "sample-password"


def test_identity_fields_and_credentials_are_validated_without_echo() -> None:
    """Reject connection identity changes, URL credentials and unsafe identifiers."""
    with pytest.raises(ValidationError):
        SourceUpdate.model_validate({"base_url": "https://another.test"})
    with pytest.raises(ValidationError):
        SourceCreate.model_validate(
            {
                "name": "Synthetic",
                "base_url": "https://user:pass@host.test",
                "auth_kind": "none",
            }
        )
    with pytest.raises(ValidationError):
        SourceCreate.model_validate(
            {"name": "Synthetic", "base_url": "https://host:bad", "auth_kind": "none"}
        )
    with pytest.raises(ValidationError):
        AdminMutation.model_validate(
            {"entity": "source", "operation": "delete", "id": "bad id", "revision": 1}
        )
    with pytest.raises(ValidationError):
        SourceCreate.model_validate(
            {"name": "Synthetic", "base_url": "https://host.test", "auth_kind": "basic"}
        )


@pytest.mark.parametrize("key", [None, "bad", "!" * 44])
def test_missing_or_invalid_fernet_key_fails_explicitly(monkeypatch, key) -> None:
    """Never fall back to a different key or plaintext credentials."""
    monkeypatch.setattr(settings, "VUI_AUTH_SECRET_KEY", key, raising=False)
    with pytest.raises(SourceConfigurationError, match="key"):
        _new_source(
            SourceCreate(
                name="Synthetic",
                base_url="https://source.test",
                auth_kind="basic",
                login="user",
                password="pass",
            )
        )


def test_http_admin_separates_permissions_and_sanitizes_failures(
    monkeypatch, caplog
) -> None:
    """Protect the HTTP route and never echo validation, SQL or credential details."""
    caplog.set_level(logging.INFO, logger="modules.search.source_admin")
    actor = Actor(
        uuid4(),
        uuid4(),
        "synthetic",
        "Synthetic",
        "local",
        frozenset({Permission.SOURCE_GRANT}),
    )
    database = SimpleNamespace(rollback=AsyncMock())

    @asynccontextmanager
    async def fake_db_context(**_kwargs):
        yield database

    monkeypatch.setattr(settings, "ROOT_URLCONF", __name__)
    monkeypatch.setattr(settings, "VUI_AUTH_ENABLED", True)
    monkeypatch.setattr(settings, "VUI_AUTH_ORIGIN", "http://testserver")
    monkeypatch.setattr(db_middleware, "lamb_db_context", fake_db_context)
    monkeypatch.setattr(middleware, "actor_from_access", AsyncMock(return_value=actor))
    snapshot = AsyncMock(
        return_value={
            "sources": [],
            "settings": None,
            "recipients": {"users": [], "groups": []},
        }
    )
    monkeypatch.setattr(source_admin, "admin_snapshot", snapshot)
    client = TestClient(create_app())
    headers = {"X-VUI-Request": "1"}
    read = client.get("/api/v1/admin/search")
    assert read.status_code == 200 and read.headers["cache-control"] == "no-store"
    snapshot.assert_awaited_once_with(database, actor)
    rejected = client.post(
        "/api/v1/admin/search",
        headers=headers,
        json={
            "entity": "source",
            "operation": "update",
            "id": "source",
            "revision": 1,
            "payload": {"password": "synthetic-secret"},
        },
    )
    assert rejected.status_code == 403
    assert rejected.json()["error_details"]["code"] == "AUTH_FORBIDDEN"
    malformed = client.post(
        "/api/v1/admin/search",
        headers=headers,
        json={
            "entity": "source",
            "operation": "update",
            "id": "source",
            "revision": 1,
            "payload": {"password": "synthetic-secret"},
            "unknown": "synthetic-secret",
        },
    )
    assert malformed.status_code == 400
    no_origin = client.post("/api/v1/admin/search", json={})
    assert no_origin.status_code == 403
    snapshot.side_effect = SQLAlchemyError("synthetic-secret")
    unavailable = client.get("/api/v1/admin/search")
    assert unavailable.status_code == 503
    assert all(
        response.headers["cache-control"] == "no-store"
        for response in (rejected, malformed, no_origin, unavailable)
    )
    assert all(
        "synthetic-secret" not in response.text
        for response in (rejected, malformed, unavailable)
    )
    assert "access audit" in caplog.text
    assert "synthetic-secret" not in caplog.text
