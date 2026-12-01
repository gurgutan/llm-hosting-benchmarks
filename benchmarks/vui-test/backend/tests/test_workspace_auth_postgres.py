"""Opt-in PostgreSQL checks for workspace ownership and object access."""

import asyncio
import os
from uuid import uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from test_workspace_contracts import workspace_document

from modules.auth.policy import Permission
from modules.auth.sessions import Actor
from modules.workspace.contracts import WorkspaceDocument
from modules.workspace.errors import (
    WorkspaceConflictError,
    WorkspaceForbiddenError,
    WorkspaceMissingError,
    WorkspaceNameConflictError,
    WorkspaceSourceMissingError,
)
from modules.workspace.repository import WorkspaceRepository
from modules.workspace.schemas import WorkspaceGrant


@pytest.fixture
def postgres_url() -> str:
    """Return the explicitly opted-in migrated disposable database."""
    url = os.environ.get("VUI_TEST_POSTGRES_URL")
    if not url:
        pytest.skip("Set VUI_TEST_POSTGRES_URL to a migrated disposable database")
    return url


def _actor(identifier, name: str, permissions=None) -> Actor:
    rights = {
        Permission.WORKSPACE_READ,
        Permission.WORKSPACE_CREATE,
        Permission.WORKSPACE_UPDATE,
        Permission.WORKSPACE_DELETE,
        Permission.WORKSPACE_SHARE,
    }
    return Actor(
        identifier,
        uuid4(),
        name,
        name,
        "local",
        frozenset(rights if permissions is None else permissions),
    )


def test_owner_grants_privacy_shared_revision_and_title_namespace(
    postgres_url: str,
) -> None:
    """Exercise direct/group access, revocation and private-owner title rules."""

    async def run() -> None:
        engine = create_async_engine(
            make_url(postgres_url).set(drivername="postgresql+asyncpg"),
            hide_parameters=True,
        )
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        token = uuid4().hex
        owner, reader, editor, stranger, admin = (
            _actor(uuid4(), f"{kind}-{token}")
            for kind in ("owner", "reader", "editor", "stranger", "admin")
        )
        admin = _actor(
            admin.user_id,
            admin.login,
            set(admin.permissions) | {Permission.WORKSPACE_ADMIN},
        )
        denied = _actor(uuid4(), f"denied-{token}", set())
        actors = (owner, reader, editor, stranger, admin, denied)
        group_id, source_id = uuid4(), f"ws-{token}"
        document = WorkspaceDocument.model_validate(
            dict(workspace_document(), title=f"First-{token}", sourceId=source_id)
        )

        async def call(actor, operation, *args):
            async with sessions() as session:
                return await getattr(WorkspaceRepository(session, actor), operation)(
                    *args
                )

        try:
            async with sessions() as session:
                for actor in actors:
                    await session.execute(
                        text("""INSERT INTO vui_auth_users
                        (id, login, login_key, display_name, provider)
                        VALUES (:id, :name, :name, :name, 'local')"""),
                        {"id": actor.user_id, "name": actor.login},
                    )
                await session.execute(
                    text("""INSERT INTO vui_auth_groups
                    (id, name, name_key, provider) VALUES (:id, :name, :name, 'local')"""),
                    {"id": group_id, "name": f"group-{token}"},
                )
                await session.execute(
                    text(
                        "INSERT INTO vui_auth_memberships (user_id, group_id) VALUES (:user_id, :group_id)"
                    ),
                    {"user_id": editor.user_id, "group_id": group_id},
                )
                await session.execute(
                    text("""INSERT INTO vui_search_sources
                    (id, revision, name, base_url, auth_kind, deleted)
                    VALUES (:id, 1, :id, 'http://example.invalid', 'none', false)"""),
                    {"id": source_id},
                )
                await session.commit()

            original = await call(owner, "create", document)
            assert (
                original.owner_id == owner.user_id
                and original.owner_name == owner.display_name
            )
            assert original.access and original.access.share and original.access.delete
            await call(stranger, "create", document)
            with pytest.raises(WorkspaceNameConflictError):
                await call(
                    owner,
                    "create",
                    document.model_copy(update={"title": f"  FIRST-{token.upper()}  "}),
                )
            await call(
                owner, "create", document.model_copy(update={"title": f"Other-{token}"})
            )
            await call(
                editor,
                "create",
                document.model_copy(update={"title": f"Changed-{token}"}),
            )
            assert [item.id for item in await call(reader, "list")] == []
            for operation, args in (
                ("get", (original.id,)),
                ("get", (uuid4(),)),
                ("update", (original.id, 1, document)),
                ("delete", (original.id, 1)),
                ("get_access", (original.id,)),
            ):
                with pytest.raises(WorkspaceMissingError):
                    await call(reader, operation, *args)
            with pytest.raises(WorkspaceForbiddenError):
                await call(denied, "list")
            assert (await call(admin, "get", original.id)).id == original.id

            grants = [
                WorkspaceGrant(type="user", id=reader.user_id, level="read"),
                WorkspaceGrant(type="user", id=editor.user_id, level="read"),
                WorkspaceGrant(type="group", id=group_id, level="edit"),
            ]
            access = await call(owner, "replace_access", original.id, 1, grants)
            assert access.revision == 2 and len(access.grants) == 3
            assert any(
                item.id == group_id and item.provider == "local"
                for item in access.grants
            )
            recipients = await call(owner, "recipients", original.id, token)
            assert any(
                item.id == group_id and item.type == "group" for item in recipients
            )
            assert len(recipients) <= 20
            readable = await call(reader, "get", original.id)
            assert readable.access and readable.access.read and not readable.access.edit
            editable = await call(editor, "get", original.id)
            assert (
                editable.access
                and editable.access.edit
                and not editable.access.share
                and not editable.access.delete
            )
            for operation, args in (
                ("update", (original.id, 2, document)),
                ("delete", (original.id, 2)),
                ("get_access", (original.id,)),
            ):
                with pytest.raises(WorkspaceMissingError):
                    await call(reader, operation, *args)
            with pytest.raises(WorkspaceNameConflictError):
                await call(
                    editor,
                    "update",
                    original.id,
                    2,
                    document.model_copy(update={"title": f"OTHER-{token.upper()}"}),
                )
            updated = await call(
                editor,
                "update",
                original.id,
                2,
                document.model_copy(update={"title": f"Changed-{token}"}),
            )
            assert updated.revision == 3
            with pytest.raises(WorkspaceConflictError):
                await call(owner, "replace_access", original.id, 2, [])
            with pytest.raises(WorkspaceConflictError):
                await call(editor, "update", original.id, 2, document)
            access = await call(owner, "replace_access", original.id, 3, grants[:2])
            assert (
                access.revision == 4
                and (await call(editor, "get", original.id)).access.read
            )
            with pytest.raises(WorkspaceMissingError):
                await call(editor, "update", original.id, 4, document)
            await call(owner, "replace_access", original.id, 4, [])
            with pytest.raises(WorkspaceMissingError):
                await call(editor, "get", original.id)
            assert original.id not in {item.id for item in await call(reader, "list")}

            barrier = asyncio.Barrier(2)

            async def race(operation, *args):
                await barrier.wait()
                try:
                    await call(owner, operation, *args)
                    return "saved"
                except WorkspaceConflictError:
                    return "conflict"

            assert sorted(
                await asyncio.gather(
                    race("update", original.id, 5, document),
                    race("replace_access", original.id, 5, []),
                )
            ) == ["conflict", "saved"]
            assert (await call(owner, "get", original.id)).revision == 6
        finally:
            async with sessions() as session:
                await session.execute(
                    text("DELETE FROM vui_workspaces WHERE owner_id = ANY(:ids)"),
                    {"ids": [actor.user_id for actor in actors]},
                )
                await session.execute(
                    text("DELETE FROM vui_auth_groups WHERE id = :id"), {"id": group_id}
                )
                await session.execute(
                    text("DELETE FROM vui_auth_users WHERE id = ANY(:ids)"),
                    {"ids": [actor.user_id for actor in actors]},
                )
                await session.execute(
                    text("DELETE FROM vui_search_sources WHERE id = :id"),
                    {"id": source_id},
                )
                await session.commit()
            await engine.dispose()

    asyncio.run(run())


def test_legacy_transfer_and_existing_missing_source(postgres_url: str) -> None:
    """Preserve legacy data on transfer and hide owned rows from legacy clients."""

    async def run() -> None:
        engine = create_async_engine(
            make_url(postgres_url).set(drivername="postgresql+asyncpg"),
            hide_parameters=True,
        )
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        token = uuid4().hex
        owner = _actor(uuid4(), f"owner-{token}")
        recipient = _actor(uuid4(), f"recipient-{token}")
        document = WorkspaceDocument.model_validate(
            dict(
                workspace_document(),
                title=f"Legacy-{token}",
                sourceId=f"missing-{token}",
            )
        )
        created = None
        try:
            async with sessions() as session:
                for actor in (owner, recipient):
                    await session.execute(
                        text("""INSERT INTO vui_auth_users
                        (id, login, login_key, display_name, provider)
                        VALUES (:id, :name, :name, :name, 'local')"""),
                        {"id": actor.user_id, "name": actor.login},
                    )
                await session.commit()
            async with sessions() as session:
                created = await WorkspaceRepository(session).create(document)
            async with sessions() as session:
                await session.execute(
                    text(
                        "UPDATE vui_workspaces SET owner_id = :owner WHERE id = :id AND owner_id IS NULL"
                    ),
                    {"owner": owner.user_id, "id": created.id},
                )
                await session.commit()
            async with sessions() as session:
                legacy = WorkspaceRepository(session)
                assert created.id not in {row.id for row in await legacy.list()}
                with pytest.raises(WorkspaceMissingError):
                    await legacy.get(created.id)
                with pytest.raises(WorkspaceMissingError):
                    await legacy.update(created.id, 1, document)
                with pytest.raises(WorkspaceMissingError):
                    await legacy.delete(created.id, 1)
            async with sessions() as session:
                repository = WorkspaceRepository(session, owner)
                restored = await repository.get(created.id)
                assert restored.revision == 1 and restored.workspace == document
                updated = await repository.update(
                    created.id,
                    1,
                    document.model_copy(update={"title": f"Retained-{token}"}),
                )
                assert updated.revision == 2
                await repository.replace_access(
                    created.id,
                    2,
                    [WorkspaceGrant(type="user", id=recipient.user_id, level="read")],
                )
            async with sessions() as session:
                await session.execute(
                    text(
                        "UPDATE vui_workspaces SET owner_id = :owner WHERE id = :id AND owner_id IS NULL"
                    ),
                    {"owner": recipient.user_id, "id": created.id},
                )
                await session.commit()
            async with sessions() as session:
                access = await WorkspaceRepository(session, owner).get_access(
                    created.id
                )
                assert access.owner_id == owner.user_id and access.revision == 3
                assert (
                    len(access.grants) == 1 and access.grants[0].id == recipient.user_id
                )
            async with sessions() as session:
                with pytest.raises(WorkspaceSourceMissingError):
                    await WorkspaceRepository(session, owner).update(
                        created.id,
                        3,
                        document.model_copy(update={"sourceId": f"other-{token}"}),
                    )
        finally:
            async with sessions() as session:
                if created is not None:
                    await session.execute(
                        text("DELETE FROM vui_workspaces WHERE id = :id"),
                        {"id": created.id},
                    )
                await session.execute(
                    text("DELETE FROM vui_auth_users WHERE id = ANY(:ids)"),
                    {"ids": [owner.user_id, recipient.user_id]},
                )
                await session.commit()
            await engine.dispose()

    asyncio.run(run())


@pytest.mark.parametrize("operation", ["create", "update"])
def test_source_deletion_and_workspace_save_are_serialized(
    postgres_url: str, operation: str
) -> None:
    """A source deletion and a new workspace reference cannot both commit."""
    from modules.search.source_admin import AdminFailure, _delete_source
    from modules.search.source_models import SOURCE_MUTATION_LOCK, SearchSource

    async def run() -> None:
        engine = create_async_engine(
            make_url(postgres_url).set(drivername="postgresql+asyncpg"),
            hide_parameters=True,
        )
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        token = uuid4().hex
        owner = _actor(uuid4(), f"race-{token}")
        original_source, target_source = f"old-{token}", f"target-{token}"
        document = WorkspaceDocument.model_validate(
            dict(workspace_document(), title=f"Race-{token}", sourceId=target_source)
        )
        original = None

        async def delete_source(locked=None, release=None):
            async with sessions() as session:
                await session.execute(
                    text("SELECT pg_advisory_xact_lock(:key)"),
                    {"key": SOURCE_MUTATION_LOCK},
                )
                source = await session.get(SearchSource, target_source)
                assert source is not None
                if locked is not None:
                    locked.set()
                if release is not None:
                    await release.wait()
                try:
                    await _delete_source(session, source)
                except AdminFailure as error:
                    await session.rollback()
                    return error.code
                await session.commit()
                return "deleted"

        async def save(locked=None, release=None):
            class PausingRepository(WorkspaceRepository):
                async def _require_source(self, source_id):
                    await super()._require_source(source_id)
                    if locked is not None:
                        locked.set()
                    if release is not None:
                        await release.wait()

            async with sessions() as session:
                repository = PausingRepository(session, owner)
                if original is None:
                    return await repository.create(document)
                return await repository.update(original.id, original.revision, document)

        try:
            async with sessions() as session:
                await session.execute(
                    text("""INSERT INTO vui_auth_users
                    (id, login, login_key, display_name, provider)
                    VALUES (:id, :name, :name, :name, 'local')"""),
                    {"id": owner.user_id, "name": owner.login},
                )
                for source_id in (original_source, target_source):
                    await session.execute(
                        text("""INSERT INTO vui_search_sources
                        (id, revision, name, base_url, auth_kind, deleted)
                        VALUES (:id, 1, :id, 'http://example.invalid', 'none', false)"""),
                        {"id": source_id},
                    )
                await session.commit()
            if operation == "update":
                async with sessions() as session:
                    original = await WorkspaceRepository(session, owner).create(
                        document.model_copy(update={"sourceId": original_source})
                    )

            locked, release = asyncio.Event(), asyncio.Event()
            deleting = asyncio.create_task(delete_source(locked, release))
            await locked.wait()
            saving = asyncio.create_task(save())
            done, _ = await asyncio.wait({saving}, timeout=0.1)
            assert not done
            release.set()
            assert await deleting == "deleted"
            with pytest.raises(WorkspaceSourceMissingError):
                await saving

            async with sessions() as session:
                await session.execute(
                    text(
                        "UPDATE vui_search_sources SET deleted = false WHERE id = :id"
                    ),
                    {"id": target_source},
                )
                await session.commit()
            locked, release = asyncio.Event(), asyncio.Event()
            saving = asyncio.create_task(save(locked, release))
            await locked.wait()
            deleting = asyncio.create_task(delete_source())
            done, _ = await asyncio.wait({deleting}, timeout=0.1)
            assert not done
            release.set()
            saved = await saving
            assert saved.workspace.sourceId == target_source
            assert await deleting == "SOURCE_IN_USE"
        finally:
            async with sessions() as session:
                await session.execute(
                    text("DELETE FROM vui_workspaces WHERE owner_id = :id"),
                    {"id": owner.user_id},
                )
                await session.execute(
                    text("DELETE FROM vui_auth_users WHERE id = :id"),
                    {"id": owner.user_id},
                )
                await session.execute(
                    text("DELETE FROM vui_search_sources WHERE id IN (:old, :target)"),
                    {"old": original_source, "target": target_source},
                )
                await session.commit()
            await engine.dispose()

    asyncio.run(run())
