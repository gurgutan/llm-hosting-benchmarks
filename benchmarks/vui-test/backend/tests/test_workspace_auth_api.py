"""Check enabled workspace transport and strict assignment input contracts."""

from contextlib import asynccontextmanager
from datetime import UTC, datetime
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from asgi_app import create_app
from django.conf import settings
from http_client import TestClient
from lamb.middleware import db as db_middleware
from pydantic import ValidationError
from test_workspace_contracts import workspace_document

from modules.auth import middleware
from modules.auth.policy import Permission
from modules.auth.sessions import Actor
from modules.workspace.contracts import WorkspaceDocument
from modules.workspace.schemas import (
    CreateWorkspaceInput,
    SavedWorkspaceOutput,
    WorkspaceAccessInput,
    WorkspaceAccessOutput,
    WorkspaceGrantOutput,
    WorkspacePermissions,
    WorkspaceRecipient,
)


def test_document_and_grant_inputs_reject_owner_and_assignment_forgery() -> None:
    """Reject server-owned metadata and duplicate recipients at validation."""
    doc = workspace_document()
    identifier = str(uuid4())
    for payload in (
        {"workspace": doc, "owner_id": identifier},
        {"workspace": dict(doc, owner_id=identifier)},
        {"workspace": dict(doc, grants=[])},
    ):
        with pytest.raises(ValidationError):
            CreateWorkspaceInput.model_validate(payload)
    grant = {"type": "user", "id": identifier, "level": "read"}
    assert WorkspaceAccessInput.model_validate(
        {"revision": 1, "grants": [grant]}
    ).grants[0].id == UUID(identifier)
    for payload in (
        {"revision": 1, "grants": [grant, grant]},
        {"revision": 1, "grants": [dict(grant, name="forged")]},
        {"revision": 1, "grants": [dict(grant, level="share")]},
    ):
        with pytest.raises(ValidationError):
            WorkspaceAccessInput.model_validate(payload)


@pytest.fixture
def enabled_workspace_client(monkeypatch):
    """Inject a live actor and fake repository without selecting DB columns."""
    actor = Actor(uuid4(), uuid4(), "owner", "Owner", "local", frozenset(Permission))
    workspace_id, recipient_id = uuid4(), uuid4()
    document = WorkspaceDocument.model_validate(workspace_document())
    now = datetime.now(UTC)
    workspace = SavedWorkspaceOutput(
        id=workspace_id,
        revision=1,
        created_at=now,
        updated_at=now,
        workspace=document,
        owner_id=actor.user_id,
        owner_name="Owner",
        access=WorkspacePermissions(read=True, edit=True, share=True, delete=True),
    )
    grant = WorkspaceGrantOutput(
        type="user", id=recipient_id, level="edit", name="Alice", provider="local"
    )

    class FakeRepository:
        def __init__(self, db, request_actor):
            assert request_actor == actor

        async def get(self, identifier):
            assert identifier == workspace_id
            return workspace

        async def get_access(self, identifier):
            assert identifier == workspace_id
            return WorkspaceAccessOutput(
                owner_id=actor.user_id, revision=1, grants=[grant]
            )

        async def replace_access(self, identifier, revision, grants):
            assert identifier == workspace_id and revision == 1
            assert [(item.type, item.id, item.level) for item in grants] == [
                ("user", recipient_id, "edit")
            ]
            return WorkspaceAccessOutput(
                owner_id=actor.user_id, revision=2, grants=[grant]
            )

        async def recipients(self, identifier, query):
            assert identifier == workspace_id and query == "Ali"
            return [
                WorkspaceRecipient(
                    type="user", id=recipient_id, name="Alice", provider="local"
                )
            ]

    @asynccontextmanager
    async def fake_db_context(**_kwargs):
        yield object()

    monkeypatch.setattr(db_middleware, "lamb_db_context", fake_db_context)
    monkeypatch.setattr(settings, "VUI_AUTH_ENABLED", True, raising=False)
    monkeypatch.setattr(middleware, "actor_from_access", AsyncMock(return_value=actor))
    monkeypatch.setattr("modules.workspace.views.WorkspaceRepository", FakeRepository)
    return TestClient(create_app()), actor, workspace_id, recipient_id


def test_enabled_detail_access_replacement_and_recipient_contract(
    enabled_workspace_client,
) -> None:
    """Expose owner/actions and return revisioned, labelled grants."""
    client, actor, workspace_id, recipient_id = enabled_workspace_client
    path = f"/api/v1/workspaces/{workspace_id}"
    detail = client.get(path)
    assert detail.status_code == 200
    assert detail.json()["owner_id"] == str(actor.user_id)
    assert detail.json()["owner_name"] == "Owner"
    assert detail.json()["access"] == {
        "read": True,
        "edit": True,
        "share": True,
        "delete": True,
    }
    access = client.get(f"{path}/access")
    assert access.status_code == 200
    assert access.json() == {
        "owner_id": str(actor.user_id),
        "revision": 1,
        "grants": [
            {
                "type": "user",
                "id": str(recipient_id),
                "level": "edit",
                "name": "Alice",
                "provider": "local",
            }
        ],
    }
    replacement = client.put(
        f"{path}/access",
        headers={"X-VUI-Request": "1"},
        json={
            "revision": 1,
            "grants": [{"type": "user", "id": str(recipient_id), "level": "edit"}],
        },
    )
    assert replacement.status_code == 200 and replacement.json()["revision"] == 2
    recipients = client.get(f"{path}/recipients", params={"q": "Ali"})
    assert recipients.json() == {
        "recipients": [
            {
                "type": "user",
                "id": str(recipient_id),
                "name": "Alice",
                "provider": "local",
            }
        ]
    }
    invalid = client.put(
        f"{path}/access",
        headers={"X-VUI-Request": "1"},
        json={
            "revision": 1,
            "grants": [
                {
                    "type": "user",
                    "id": str(recipient_id),
                    "level": "edit",
                    "provider": "forged",
                }
            ],
        },
    )
    assert invalid.status_code == 400
    assert all(
        "no-store" in response.headers["cache-control"]
        for response in (detail, access, replacement, recipients, invalid)
    )
