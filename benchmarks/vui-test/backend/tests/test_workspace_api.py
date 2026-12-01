"""Exercise authenticated workspace routes without a PostgreSQL dependency."""

import asyncio
from builtins import list as List
from contextlib import contextmanager
from datetime import UTC, datetime
from typing import cast
from unittest.mock import AsyncMock, patch
from uuid import UUID, uuid4

import httpx
import pytest
from asgi_app import create_app
from asyncpg import UniqueViolationError
from http_client import TestClient
from sqlalchemy.dialects.postgresql.asyncpg import AsyncAdapt_asyncpg_dbapi
from sqlalchemy.engine.result import IteratorResult, SimpleResultMetaData
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from test_workspace_contracts import workspace_document

from modules.search.contracts import SearchExecutor
from modules.workspace.contracts import WorkspaceDocument
from modules.workspace.errors import (
    WorkspaceConflictError,
    WorkspaceMissingError,
    WorkspaceNameConflictError,
    WorkspaceUnavailableError,
)
from modules.workspace.middleware import MAX_WORKSPACE_BYTES
from modules.workspace.repository import (
    WorkspaceRepository,
)
from modules.workspace.schemas import (
    SavedWorkspaceOutput,
    WorkspaceSummaryOutput,
)


class MemoryRepository(WorkspaceRepository):
    """Provide deterministic state at the persistence boundary."""

    def __init__(self) -> None:
        self.rows: dict[UUID, SavedWorkspaceOutput] = {}

    async def list(self) -> List[WorkspaceSummaryOutput]:
        """Return catalogue summaries shared by all clients."""
        return [
            WorkspaceSummaryOutput(
                id=row.id,
                title=row.workspace.title,
                source_id=row.workspace.sourceId,
                revision=row.revision,
                created_at=row.created_at,
                updated_at=row.updated_at,
            )
            for row in self.rows.values()
        ]

    async def create(self, workspace: WorkspaceDocument) -> SavedWorkspaceOutput:
        """Allocate a new committed revision."""
        self._ensure_unique_name(workspace)
        now = datetime.now(UTC)
        row = SavedWorkspaceOutput(
            id=uuid4(), revision=1, created_at=now, updated_at=now, workspace=workspace
        )
        self.rows[row.id] = row
        return row

    async def get(self, identifier: UUID) -> SavedWorkspaceOutput:
        """Find a saved workspace."""
        if identifier not in self.rows:
            raise WorkspaceMissingError
        return self.rows[identifier]

    async def update(
        self, identifier: UUID, revision: int, workspace: WorkspaceDocument
    ) -> SavedWorkspaceOutput:
        """Replace a document after comparing its revision."""
        previous = await self.get(identifier)
        if previous.revision != revision:
            raise WorkspaceConflictError
        self._ensure_unique_name(workspace, exclude=identifier)
        row = previous.model_copy(
            update={"revision": revision + 1, "workspace": workspace}
        )
        self.rows[identifier] = row
        return row

    def _ensure_unique_name(
        self, workspace: WorkspaceDocument, exclude: UUID | None = None
    ) -> None:
        normalized = workspace.title.strip().casefold()
        if any(
            item.id != exclude
            and item.workspace.title.strip().casefold() == normalized
            for item in self.rows.values()
        ):
            raise WorkspaceNameConflictError

    async def delete(self, identifier: UUID, revision: int) -> None:
        """Delete the observed revision."""
        if (await self.get(identifier)).revision != revision:
            raise WorkspaceConflictError
        del self.rows[identifier]


def test_repository_translates_database_failure() -> None:
    """Translate SQLAlchemy details before they reach the HTTP layer."""

    class FailingSession:
        async def execute(self, statement):
            raise SQLAlchemyError("private-sql-password-sentinel")

    repository = WorkspaceRepository(cast(AsyncSession, FailingSession()))
    with pytest.raises(WorkspaceUnavailableError) as caught:
        asyncio.run(repository.list())
    assert "private-sql-password-sentinel" not in str(caught.value)


def test_repository_precheck_rejects_duplicate_name_without_index() -> None:
    """Keep name uniqueness effective when an old schema lacks the index."""

    class ExistingNameResult:
        def scalar_one_or_none(self):
            return uuid4()

    class ExistingNameSession:
        async def execute(self, statement):
            return ExistingNameResult()

    repository = WorkspaceRepository(cast(AsyncSession, ExistingNameSession()))
    with pytest.raises(WorkspaceNameConflictError):
        asyncio.run(repository.create(WorkspaceDocument.model_validate(workspace_document())))


def test_multiple_existing_names_return_name_conflict() -> None:
    """Bound the existence query even when old records contain duplicates."""
    async def execute(statement):
        rows = [(uuid4(),), (uuid4(),)]
        if statement._limit_clause is not None:
            rows = rows[:statement._limit_clause.value]
        return IteratorResult(SimpleResultMetaData(["id"]), iter(rows))

    session = AsyncMock(spec=AsyncSession)
    session.execute.side_effect = execute
    repository = WorkspaceRepository(session)
    with pytest.raises(WorkspaceNameConflictError):
        asyncio.run(repository.create(WorkspaceDocument.model_validate(workspace_document())))


@pytest.mark.parametrize("constraint", ["uq_vui_workspaces_title_ci", "other_constraint"])
def test_asyncpg_wrapped_integrity_error_keeps_name_conflict(constraint):
    """Read the native constraint through SQLAlchemy's asyncpg wrapper."""
    native = UniqueViolationError("private-sql-sentinel")
    native.constraint_name = constraint  # ty: ignore[unresolved-attribute]
    wrapped = AsyncAdapt_asyncpg_dbapi.IntegrityError("private-sql-sentinel")
    wrapped.__cause__ = native
    session = AsyncMock(spec=AsyncSession)
    session.execute.side_effect = IntegrityError("private SQL", {}, wrapped)
    expected = WorkspaceNameConflictError if constraint == "uq_vui_workspaces_title_ci" else WorkspaceUnavailableError
    with pytest.raises(expected):
        asyncio.run(WorkspaceRepository(session).list())
    session.rollback.assert_awaited_once()


@contextmanager
def catalogue_app(repository: WorkspaceRepository):
    """Patch the repository constructor at the HTTP module boundary."""
    with patch(
        "modules.workspace.views.WorkspaceRepository",
        return_value=repository,
    ):
        yield create_app(search=cast(SearchExecutor, object()))


def test_catalogue_is_available_without_backend_authentication():
    """Allow the trusted reverse proxy to call the backend without credentials."""

    async def run() -> httpx.Response:
        with catalogue_app(MemoryRepository()) as app:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app),
                base_url="http://test",
            ) as client:
                return await client.get("/api/v1/workspaces")

    response = asyncio.run(run())
    assert response.status_code == 200
    assert response.json() == {"workspaces": []}


def test_two_clients_share_roundtrip_edit_delete_and_conflicts():
    """Preserve documents across users and reject stale writes and deletes."""
    document = workspace_document()
    with (
        catalogue_app(MemoryRepository()) as app,
        TestClient(app) as alice,
        TestClient(app) as bob,
    ):
        created = alice.post("/api/v1/workspaces", json={"workspace": document})
        assert created.status_code == 201
        assert created.json()["workspace"] == document
        path = f"/api/v1/workspaces/{created.json()['id']}"
        assert bob.get(path).json()["workspace"] == document
        catalogue = bob.get("/api/v1/workspaces")
        assert len(catalogue.json()["workspaces"]) == 1
        assert "query" not in catalogue.text
        updated = bob.put(
            path, json={"revision": 1, "workspace": dict(document, title="Changed")}
        )
        assert updated.status_code == 200
        assert updated.json()["revision"] == 2
        stale = alice.put(path, json={"revision": 1, "workspace": document})
        assert stale.status_code == 409
        assert alice.delete(path, params={"revision": 1}).status_code == 409
        assert alice.get(path).json()["workspace"]["title"] == "Changed"
        assert alice.delete(path, params={"revision": 2}).status_code == 204
        assert bob.get(path).status_code == 404
        assert (
            bob.put(path, json={"revision": 2, "workspace": document}).status_code
            == 404
        )
        assert bob.delete(path, params={"revision": 2}).status_code == 404
        for response in (created, catalogue, updated, stale):
            assert "no-store" in response.headers["cache-control"]


def test_catalogue_roundtrips_an_explicit_message_column():
    """Preserve the user's column selection and width on create, get and update."""
    document = workspace_document()
    document["fieldProfiles"].append({
        **document["fieldProfiles"][0], "fieldName": "_msg", "displayName": "Message",
        "observedKind": "string", "usageKind": "string", "order": 1,
        "allowedAggregators": ["count"],
    })
    document["widgets"][0].update({
        "columns": ["_msg", "_time"], "messageColumnSelected": True,
        "columnWidths": {"_msg": 240},
    })
    with catalogue_app(MemoryRepository()) as app, TestClient(app) as client:
        created = client.post("/api/v1/workspaces", json={"workspace": document})
        assert created.status_code == 201
        path = f"/api/v1/workspaces/{created.json()['id']}"
        assert created.json()["workspace"] == document
        assert client.get(path).json()["workspace"] == document
        updated = client.put(path, json={"revision": 1, "workspace": document})
        assert updated.status_code == 200
        assert updated.json()["workspace"] == document


def test_catalogue_rejects_duplicate_names_but_allows_same_record_update():
    """Compare names case-insensitively after trimming edge whitespace."""
    first = workspace_document()
    with catalogue_app(MemoryRepository()) as app, TestClient(app) as client:
        created = client.post("/api/v1/workspaces", json={"workspace": first})
        duplicate = client.post(
            "/api/v1/workspaces",
            json={"workspace": dict(first, title=f"  {first['title'].upper()}  ")},
        )
        path = f"/api/v1/workspaces/{created.json()['id']}"
        same_record = client.put(path, json={"revision": 1, "workspace": first})

    assert created.status_code == 201
    assert duplicate.status_code == 409
    assert duplicate.json()["error_code"] == 2004
    assert duplicate.json()["error_message"] == "Workspace с таким именем уже существует"
    assert same_record.status_code == 200


def test_validation_and_database_failures_are_redacted():
    """Never echo submitted bodies or SQL diagnostics in HTTP errors."""

    class FailingRepository(MemoryRepository):
        async def list(self) -> List[WorkspaceSummaryOutput]:
            raise WorkspaceUnavailableError

    with catalogue_app(FailingRepository()) as app, TestClient(app) as client:
        invalid = client.post(
            "/api/v1/workspaces",
            json={"workspace": {"credentials": "private-body-sentinel"}},
        )
        failed = client.get("/api/v1/workspaces")
    assert invalid.status_code == 400
    assert "private-body-sentinel" not in invalid.text
    assert "credentials" not in invalid.text
    assert failed.status_code == 503
    assert failed.json() == {
        "error_code": 2003,
        "error_message": "Каталог workspace временно недоступен",
        "error_details": {"retryable": True},
    }
    assert "private-sql-password-sentinel" not in failed.text
    assert "no-store" in failed.headers["cache-control"]


def test_oversized_body_uses_the_standard_lamb_error():
    """Apply Django's request limit and let Lamb serialize the failure."""

    async def run():
        with catalogue_app(MemoryRepository()) as app:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app),
                base_url="http://test",
            ) as client:
                return await client.post(
                    "/api/v1/workspaces",
                    content=b"x" * (MAX_WORKSPACE_BYTES + 1),
                )

    response = asyncio.run(run())
    assert response.status_code == 400
    assert response.json() == {
        "error_code": 14,
        "error_message": "Request data too big",
        "error_details": None,
    }
    assert "no-store" in response.headers["cache-control"]
