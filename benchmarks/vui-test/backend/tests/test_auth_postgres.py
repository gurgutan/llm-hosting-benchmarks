"""Opt-in session and role checks against a migrated disposable PostgreSQL."""

import asyncio
import os
from uuid import uuid4

import pytest
from django.contrib.auth.hashers import make_password
from sqlalchemy import delete, update
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from modules.auth.models import (
    AuthGroup,
    AuthGroupRole,
    AuthMembership,
    AuthRole,
    AuthRolePermission,
    AuthUser,
    AuthUserRole,
)
from modules.auth.policy import OPERATOR_ROLE_ID, Permission
from modules.auth.sessions import (
    actor_from_access,
    change_password,
    describe_access,
    identity_key,
    login,
    logout,
    refresh_session,
)


def test_local_session_rotation_and_role_revocation() -> None:
    """Test additive roles and single-use rotation across request sessions."""
    database_url = os.environ.get("VUI_TEST_AUTH_POSTGRES_URL")
    if not database_url:
        pytest.skip("Set VUI_TEST_AUTH_POSTGRES_URL to a migrated disposable database")
    database = make_url(database_url).set(drivername="postgresql+asyncpg")

    async def run() -> None:
        engine = create_async_engine(database, hide_parameters=True)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        user_id, group_id, role_id = uuid4(), uuid4(), uuid4()
        name = f"synthetic-{user_id.hex}"
        password = "synthetic-password-first"
        replacement = "synthetic-password-second"
        try:
            async with sessions() as db:
                db.add_all(
                    [
                        AuthUser(
                            id=user_id,
                            login=name,
                            login_key=identity_key(name),
                            display_name="Synthetic operator",
                            password_hash=make_password(password),
                        ),
                        AuthGroup(id=group_id, name=name, name_key=name),
                        AuthRole(id=role_id, name=name, name_key=name),
                    ]
                )
                await db.flush()
                db.add_all(
                    [
                        AuthMembership(user_id=user_id, group_id=group_id),
                        AuthGroupRole(group_id=group_id, role_id=OPERATOR_ROLE_ID),
                        AuthUserRole(user_id=user_id, role_id=role_id),
                        AuthRolePermission(
                            role_id=role_id, permission=Permission.SEARCH_READ
                        ),
                    ]
                )
                await db.commit()

            async with sessions() as db:
                issued = await login(db, name.upper(), password)
                own_access = await describe_access(db, user_id)
            assert issued is not None
            assert Permission.SEARCH_EXPORT in issued.actor.permissions
            assert own_access["permissions"] == sorted(issued.actor.permissions)
            assert isinstance(own_access["roles"], list)
            assert {(role["id"], role["group_id"]) for role in own_access["roles"]} == {
                (str(role_id), None),
                (str(OPERATOR_ROLE_ID), str(group_id)),
            }

            barrier = asyncio.Barrier(2)

            async def rotate():
                async with sessions() as db:
                    await barrier.wait()
                    return await refresh_session(db, issued.refresh)

            results = [
                result for result in await asyncio.gather(rotate(), rotate()) if result
            ]
            assert len(results) == 1
            current = results[0]
            assert current.actor.session_id == issued.actor.session_id
            assert current.expires_at == issued.expires_at

            async with sessions() as db:
                assert await actor_from_access(db, issued.access) is None
                assert await refresh_session(db, issued.refresh) is None
                await db.execute(
                    delete(AuthMembership).where(AuthMembership.user_id == user_id)
                )
                await db.commit()
            async with sessions() as db:
                actor = await actor_from_access(db, current.access)
                assert actor is not None
                assert actor.permissions == frozenset({Permission.SEARCH_READ})
                await db.execute(
                    update(AuthUser)
                    .where(AuthUser.id == user_id)
                    .values(is_active=False)
                )
                await db.commit()
            async with sessions() as db:
                assert await actor_from_access(db, current.access) is None
                assert await refresh_session(db, current.refresh) is None
                await db.execute(
                    update(AuthUser)
                    .where(AuthUser.id == user_id)
                    .values(is_active=True)
                )
                await db.commit()
            async with sessions() as db:
                other = await login(db, name, password)
                assert other is not None
                assert await change_password(db, other.actor, password, replacement)
            async with sessions() as db:
                assert await actor_from_access(db, current.access) is None
                assert await refresh_session(db, current.refresh) is None
                assert await actor_from_access(db, other.access) is None
                assert await login(db, name, password) is None
                final = await login(db, name, replacement)
                assert final is not None
                await logout(db, final.access, final.refresh)
                assert await actor_from_access(db, final.access) is None
                assert await refresh_session(db, final.refresh) is None
        finally:
            async with sessions() as db:
                await db.execute(delete(AuthUser).where(AuthUser.id == user_id))
                await db.execute(delete(AuthGroup).where(AuthGroup.id == group_id))
                await db.execute(delete(AuthRole).where(AuthRole.id == role_id))
                await db.commit()
            await engine.dispose()

    asyncio.run(run())
