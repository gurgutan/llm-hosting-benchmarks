"""Opt-in PostgreSQL persistence and compare-and-swap integration checks."""

import asyncio
import os

import pytest
from sqlalchemy import text
from sqlalchemy.engine import URL, make_url
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from test_workspace_contracts import workspace_document

from modules.workspace.contracts import WorkspaceDocument
from modules.workspace.errors import (
    WorkspaceConflictError,
    WorkspaceMissingError,
    WorkspaceNameConflictError,
)
from modules.workspace.repository import WorkspaceRepository


@pytest.fixture
def postgres_url() -> str:
    """Return an explicitly opted-in migrated disposable database URL."""
    url = os.environ.get("VUI_TEST_POSTGRES_URL")
    if not url:
        pytest.skip(
            "Set VUI_TEST_POSTGRES_URL to a migrated disposable PostgreSQL database"
        )
    return url


def _async_url(url: str) -> URL:
    return make_url(url).set(drivername="postgresql+asyncpg")


def test_committed_document_survives_independent_request_sessions(
    postgres_url: str,
) -> None:
    """Persist exact optional fields through independent async sessions."""

    async def run() -> None:
        engine = create_async_engine(_async_url(postgres_url), hide_parameters=True)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        document = WorkspaceDocument.model_validate(workspace_document())
        created = None
        try:
            async with sessions() as session:
                repository = WorkspaceRepository(session)
                assert await repository.ready()
                created = await repository.create(document)
            async with sessions() as session:
                repository = WorkspaceRepository(session)
                restored = await repository.get(created.id)
                assert restored.workspace == document
                assert any(item.id == created.id for item in await repository.list())
                applied = await session.scalar(
                    text("SELECT count(*) FROM vui_migrations WHERE is_applied")
                )
                assert applied
        finally:
            if created is not None:
                async with sessions() as session:
                    await WorkspaceRepository(session).delete(created.id, 1)
            await engine.dispose()

    asyncio.run(run())


def test_concurrent_writers_accept_exactly_one_revision(postgres_url: str) -> None:
    """Race separate request sessions against the same observed revision."""

    async def run() -> None:
        engine = create_async_engine(_async_url(postgres_url), hide_parameters=True)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        document = WorkspaceDocument.model_validate(workspace_document())
        async with sessions() as session:
            created = await WorkspaceRepository(session).create(document)
        barrier = asyncio.Barrier(2)

        async def update(title: str) -> str:
            async with sessions() as session:
                repository = WorkspaceRepository(session)
                await barrier.wait()
                try:
                    await repository.update(
                        created.id,
                        1,
                        document.model_copy(update={"title": title}),
                    )
                    return "saved"
                except WorkspaceConflictError:
                    return "conflict"

        try:
            assert sorted(
                await asyncio.gather(update("Writer A"), update("Writer B"))
            ) == [
                "conflict",
                "saved",
            ]
            async with sessions() as session:
                repository = WorkspaceRepository(session)
                assert (await repository.get(created.id)).revision == 2
                with pytest.raises(WorkspaceConflictError):
                    await repository.delete(created.id, 1)
            async with sessions() as session:
                repository = WorkspaceRepository(session)
                await repository.delete(created.id, 2)
                with pytest.raises(WorkspaceMissingError):
                    await repository.get(created.id)
        finally:
            async with sessions() as session:
                repository = WorkspaceRepository(session)
                try:
                    row = await repository.get(created.id)
                    await repository.delete(created.id, row.revision)
                except WorkspaceMissingError:
                    pass
            await engine.dispose()


def test_postgres_rejects_duplicate_workspace_names(postgres_url: str) -> None:
    """Enforce normalized name uniqueness in the clean deployment schema."""

    async def run() -> None:
        engine = create_async_engine(_async_url(postgres_url), hide_parameters=True)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        document = WorkspaceDocument.model_validate(workspace_document())
        created = None
        try:
            async with sessions() as session:
                created = await WorkspaceRepository(session).create(document)
            async with sessions() as session:
                with pytest.raises(WorkspaceNameConflictError):
                    await WorkspaceRepository(session).create(
                        document.model_copy(update={"title": f"  {document.title.upper()}  "})
                    )
        finally:
            if created is not None:
                async with sessions() as session:
                    await WorkspaceRepository(session).delete(created.id, 1)
            await engine.dispose()

    asyncio.run(run())
