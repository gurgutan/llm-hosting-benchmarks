"""Exercise RBAC mutations and last-administrator invariants on PostgreSQL."""

import asyncio
import os
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from modules.auth import admin, admin_schemas, sessions
from modules.auth.models import (
    AuthGroup,
    AuthRole,
    AuthRolePermission,
    AuthSession,
    AuthUser,
    AuthUserRole,
)
from modules.auth.policy import ADMIN_ROLE_ID, OPERATOR_ROLE_ID, Permission


@asynccontextmanager
async def isolated_storage():
    """Create a migrated temporary schema in an explicitly configured test database."""
    url = os.environ.get("VUI_TEST_AUTH_POSTGRES_URL")
    if not url:
        pytest.skip(
            "Set VUI_TEST_AUTH_POSTGRES_URL to a disposable PostgreSQL database"
        )
    database = make_url(url).set(drivername="postgresql+asyncpg")
    schema = f"test_access_{uuid4().hex}"
    owner = create_async_engine(database, hide_parameters=True)
    async with owner.begin() as connection:
        await connection.exec_driver_sql(f'CREATE SCHEMA "{schema}"')
    engine = create_async_engine(
        database,
        hide_parameters=True,
        connect_args={"server_settings": {"search_path": schema}},
    )
    try:
        sql = (Path(__file__).parents[1] / "migrations/sql/002.sql").read_text()
        async with engine.begin() as connection:
            for statement in sql.split(";"):
                if statement.strip():
                    await connection.exec_driver_sql(statement)
        yield async_sessionmaker(engine, expire_on_commit=False)
    finally:
        await engine.dispose()
        async with owner.begin() as connection:
            await connection.exec_driver_sql(f'DROP SCHEMA "{schema}" CASCADE')
        await owner.dispose()


def command(entity, operation, payload, *, target=None, revision=None):
    """Build the exact public command envelope."""
    return admin_schemas.Command.model_validate(
        {
            "entity": entity,
            "operation": operation,
            "payload": payload,
            **({"id": str(target), "revision": revision} if target is not None else {}),
        }
    )


async def seed_actor(db, *, role_id=ADMIN_ROLE_ID, permissions=None):
    """Create a synthetic active local identity, role assignment and session."""
    user_id, session_id = uuid4(), uuid4()
    name = f"synthetic-{user_id.hex}"
    now = datetime.now(UTC)
    db.add(
        AuthUser(
            id=user_id,
            login=name,
            login_key=name,
            display_name=name,
            provider="local",
            password_hash="!",
            is_active=True,
            revision=1,
        )
    )
    await db.flush()
    db.add_all(
        [
            AuthUserRole(user_id=user_id, role_id=role_id),
            AuthSession(
                id=session_id,
                user_id=user_id,
                access_digest=uuid4().hex * 2,
                refresh_digest=uuid4().hex * 2,
                created_at=now,
                access_expires_at=now + timedelta(minutes=15),
                expires_at=now + timedelta(hours=12),
            ),
        ]
    )
    await db.commit()
    return sessions.Actor(
        user_id,
        session_id,
        name,
        name,
        "local",
        frozenset(Permission) if permissions is None else frozenset(permissions),
    )


async def change(factory, actor, request):
    """Run one request in its own database session."""
    async with factory() as db:
        return await admin.mutate(db, actor, request)


async def expect_error(factory, actor, request, code):
    """Check a rejected mutation and its stable public code."""
    with pytest.raises(admin.AccessError) as caught:
        await change(factory, actor, request)
    assert caught.value.code == code


def test_assignments_revisions_lockout_and_session_revocation():
    """Preserve grants, origin details and last-admin access across every mutation."""

    async def run():
        async with isolated_storage() as factory:
            async with factory() as db:
                actor = await seed_actor(db)
            group = await change(
                factory, actor, command("group", "create", {"name": "Guard"})
            )
            group_id = UUID(group["id"])
            await change(
                factory,
                actor,
                command(
                    "group",
                    "set_members",
                    {"user_ids": [str(actor.user_id)]},
                    target=group_id,
                    revision=1,
                ),
            )
            await change(
                factory,
                actor,
                command(
                    "group",
                    "set_roles",
                    {"role_ids": [str(ADMIN_ROLE_ID)]},
                    target=group_id,
                    revision=2,
                ),
            )
            await change(
                factory,
                actor,
                command(
                    "user",
                    "set_roles",
                    {"role_ids": []},
                    target=actor.user_id,
                    revision=1,
                ),
            )
            for operation, payload in (
                ("set_members", {"user_ids": []}),
                ("set_roles", {"role_ids": []}),
                ("delete", {}),
            ):
                await expect_error(
                    factory,
                    actor,
                    command(
                        "group",
                        operation,
                        payload,
                        target=group_id,
                        revision=3,
                    ),
                    "ACCESS_LAST_ADMIN",
                )
            await expect_error(
                factory,
                actor,
                command(
                    "user",
                    "update",
                    {"is_active": False},
                    target=actor.user_id,
                    revision=2,
                ),
                "ACCESS_LAST_ADMIN",
            )
            async with factory() as db:
                assert await db.get(AuthSession, actor.session_id) is not None
                assert (await db.get(AuthGroup, group_id)).revision == 3
                assert (await db.get(AuthUser, actor.user_id)).is_active

            user = await change(
                factory,
                actor,
                command(
                    "user",
                    "create",
                    {
                        "login": "new-user",
                        "display_name": "New user",
                        "password": "synthetic-secret-password",
                    },
                ),
            )
            user_id = UUID(user["id"])
            role = await change(
                factory,
                actor,
                command(
                    "role",
                    "create",
                    {
                        "name": "Search role",
                        "description": "",
                        "permissions": ["search.read"],
                    },
                ),
            )
            role_id = UUID(role["id"])
            other_group = await change(
                factory, actor, command("group", "create", {"name": "Search group"})
            )
            other_id = UUID(other_group["id"])
            await change(
                factory,
                actor,
                command(
                    "group",
                    "set_members",
                    {"user_ids": [str(user_id)]},
                    target=other_id,
                    revision=1,
                ),
            )
            await change(
                factory,
                actor,
                command(
                    "group",
                    "set_roles",
                    {"role_ids": [str(role_id)]},
                    target=other_id,
                    revision=2,
                ),
            )
            await change(
                factory,
                actor,
                command(
                    "user",
                    "set_roles",
                    {"role_ids": [str(role_id)]},
                    target=user_id,
                    revision=1,
                ),
            )
            async with factory() as db:
                data = await admin.snapshot(db, actor)
            user_rows = cast(list[dict[str, Any]], data["users"])
            user_row = next(row for row in user_rows if row["id"] == str(user_id))
            assert user_row["direct_role_ids"] == [str(role_id)]
            assert user_row["group_ids"] == [str(other_id)]
            assert user_row["effective_permissions"] == [
                {
                    "permission": "search.read",
                    "sources": [
                        {"role_id": str(role_id), "group_id": None},
                        {"role_id": str(role_id), "group_id": str(other_id)},
                    ],
                }
            ]
            assert "synthetic-secret-password" not in repr(data)
            await expect_error(
                factory,
                actor,
                command(
                    "role",
                    "delete",
                    {},
                    target=role_id,
                    revision=1,
                ),
                "ACCESS_ASSIGNED",
            )
            await expect_error(
                factory,
                actor,
                command(
                    "role",
                    "update",
                    {
                        "name": "Changed",
                        "description": "",
                        "permissions": [],
                    },
                    target=ADMIN_ROLE_ID,
                    revision=1,
                ),
                "ACCESS_BUILTIN",
            )
            await expect_error(
                factory,
                actor,
                command(
                    "role",
                    "create",
                    {
                        "name": "Bad permission",
                        "description": "",
                        "permissions": ["not.real"],
                    },
                ),
                "ACCESS_INPUT",
            )
            await expect_error(
                factory,
                actor,
                command(
                    "user",
                    "update",
                    {"display_name": "Stale"},
                    target=user_id,
                    revision=1,
                ),
                "ACCESS_REVISION",
            )
            async with factory() as db:
                now = datetime.now(UTC)
                old_session = uuid4()
                db.add(
                    AuthSession(
                        id=old_session,
                        user_id=user_id,
                        access_digest=uuid4().hex * 2,
                        refresh_digest=uuid4().hex * 2,
                        created_at=now,
                        access_expires_at=now + timedelta(minutes=15),
                        expires_at=now + timedelta(hours=12),
                    )
                )
                await db.commit()
            await change(
                factory,
                actor,
                command(
                    "user",
                    "reset_password",
                    {
                        "password": "synthetic-replacement-password",
                    },
                    target=user_id,
                    revision=2,
                ),
            )
            async with factory() as db:
                assert await db.get(AuthSession, old_session) is None
                now = datetime.now(UTC)
                another_session = uuid4()
                db.add(
                    AuthSession(
                        id=another_session,
                        user_id=user_id,
                        access_digest=uuid4().hex * 2,
                        refresh_digest=uuid4().hex * 2,
                        created_at=now,
                        access_expires_at=now + timedelta(minutes=15),
                        expires_at=now + timedelta(hours=12),
                    )
                )
                await db.commit()
            await change(
                factory,
                actor,
                command(
                    "user",
                    "update",
                    {"is_active": False},
                    target=user_id,
                    revision=3,
                ),
            )
            async with factory() as db:
                assert await db.get(AuthSession, another_session) is None
                data = await admin.snapshot(db, actor)
            user_rows = cast(list[dict[str, Any]], data["users"])
            disabled = next(row for row in user_rows if row["id"] == str(user_id))
            assert disabled["effective_permissions"] == []

    asyncio.run(run())


def test_independent_permissions_filter_snapshot_and_commands():
    """Group managers can manage membership without reading role assignments."""

    async def run():
        async with isolated_storage() as factory:
            async with factory() as db:
                await seed_actor(db)
                role_id = uuid4()
                db.add(
                    AuthRole(
                        id=role_id,
                        name="Group manager",
                        name_key="group manager",
                        revision=1,
                    )
                )
                await db.flush()
                db.add(
                    AuthRolePermission(
                        role_id=role_id, permission=Permission.GROUP_MANAGE
                    )
                )
                await db.commit()
                actor = await seed_actor(
                    db, role_id=role_id, permissions={Permission.GROUP_MANAGE}
                )
            async with factory() as db:
                data = await admin.snapshot(db, actor)
            assert data["users"] and data["roles"] == [] and data["permissions"] == []
            user_rows = cast(list[dict[str, Any]], data["users"])
            assert "group_ids" in user_rows[0]
            assert "direct_role_ids" not in user_rows[0]
            assert "effective_permissions" not in user_rows[0]
            group = await change(
                factory, actor, command("group", "create", {"name": "Members"})
            )
            await expect_error(
                factory,
                actor,
                command(
                    "group",
                    "set_roles",
                    {"role_ids": [str(ADMIN_ROLE_ID)]},
                    target=group["id"],
                    revision=1,
                ),
                "AUTH_FORBIDDEN",
            )
            async with factory() as db:
                role = await db.get(
                    AuthRolePermission, (role_id, Permission.GROUP_MANAGE)
                )
                assert role is not None
                await db.delete(role)
                await db.commit()
            await expect_error(
                factory,
                actor,
                command("group", "create", {"name": "Revoked manager"}),
                "AUTH_FORBIDDEN",
            )

    asyncio.run(run())


def test_concurrent_removal_of_two_last_administrators_is_serialized():
    """Concurrent updates cannot deactivate both remaining administrators."""

    async def run():
        async with isolated_storage() as factory:
            async with factory() as db:
                first = await seed_actor(db)
                second = await seed_actor(db)
                manager_role = uuid4()
                db.add(
                    AuthRole(
                        id=manager_role,
                        name="User manager",
                        name_key="user manager",
                        revision=1,
                    )
                )
                await db.flush()
                db.add(
                    AuthRolePermission(
                        role_id=manager_role, permission=Permission.USER_MANAGE
                    )
                )
                await db.commit()
                manager = await seed_actor(
                    db, role_id=manager_role, permissions={Permission.USER_MANAGE}
                )
            barrier = asyncio.Barrier(2)

            async def deactivate(user_id):
                await barrier.wait()
                try:
                    return await change(
                        factory,
                        manager,
                        command(
                            "user",
                            "update",
                            {"is_active": False},
                            target=user_id,
                            revision=1,
                        ),
                    )
                except admin.AccessError as error:
                    return error.code

            outcomes = await asyncio.gather(
                deactivate(first.user_id), deactivate(second.user_id)
            )
            assert sum(isinstance(outcome, dict) for outcome in outcomes) == 1
            assert "ACCESS_LAST_ADMIN" in outcomes
            async with factory() as db:
                active = (
                    await db.scalars(
                        select(AuthUser.id).where(
                            AuthUser.id.in_([first.user_id, second.user_id]),
                            AuthUser.is_active,
                        )
                    )
                ).all()
                assert len(active) == 1
            survivor = first if first.user_id == active[0] else second
            group = await change(
                factory, survivor, command("group", "create", {"name": "Concurrent"})
            )
            barrier = asyncio.Barrier(2)

            async def change_group(operation, payload):
                await barrier.wait()
                try:
                    return await change(
                        factory,
                        survivor,
                        command(
                            "group", operation, payload, target=group["id"], revision=1
                        ),
                    )
                except admin.AccessError as error:
                    return error.code

            outcomes = await asyncio.gather(
                change_group("set_members", {"user_ids": [str(manager.user_id)]}),
                change_group("set_roles", {"role_ids": [str(OPERATOR_ROLE_ID)]}),
            )
            assert sum(isinstance(outcome, dict) for outcome in outcomes) == 1
            assert "ACCESS_REVISION" in outcomes

    asyncio.run(run())
