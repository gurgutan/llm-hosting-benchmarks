"""Exercise source activation and administration on isolated PostgreSQL schemas."""

import asyncio
import os
from contextlib import asynccontextmanager
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from secrets import token_urlsafe
from uuid import uuid4

import httpx
import pytest
from asgi_app import create_app
from cryptography.fernet import Fernet
from django.conf import settings
from lamb.middleware import db as db_middleware
from pydantic import ValidationError
from sqlalchemy import create_engine, delete
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import Session

from modules.auth.models import (
    AuthGroup,
    AuthMembership,
    AuthSession,
    AuthUser,
    AuthUserRole,
)
from modules.auth.policy import ADMIN_ROLE_ID, Permission
from modules.auth.sessions import ACCESS_COOKIE, Actor, token_digest
from modules.core.models import SavedWorkspace
from modules.search.source_admin import AdminFailure, admin_snapshot, mutate
from modules.search.source_config import (
    SourceConfigurationError,
    allowed_source_ids,
    load_runtime,
    runtime_revision,
    seed_runtime,
)
from modules.search.source_models import SearchSource
from modules.search.source_schemas import AdminMutation
from vui.settings import SourceConfig

SQL_DIR = Path(__file__).resolve().parents[1] / "migrations" / "sql"


def test_sources_persist_access_and_revisions(monkeypatch) -> None:
    """Exercise activation, secret protection, grants and cross-session conflicts."""
    database_url = os.environ.get("VUI_TEST_POSTGRES_URL")
    if not database_url:
        pytest.skip("Set VUI_TEST_POSTGRES_URL to a disposable PostgreSQL database")
    key = Fernet.generate_key().decode("ascii")
    monkeypatch.setattr(settings, "VUI_AUTH_SECRET_KEY", key, raising=False)
    schema = f"test_sources_{uuid4().hex}"
    url = make_url(database_url)
    admin_engine = create_engine(
        url.set(drivername="postgresql+psycopg"), hide_parameters=True
    )
    sync_engine = create_engine(
        url.set(drivername="postgresql+psycopg"),
        connect_args={"options": f"-c search_path={schema}"},
        hide_parameters=True,
    )
    async_engine = create_async_engine(
        url.set(drivername="postgresql+asyncpg"),
        connect_args={"server_settings": {"search_path": schema}},
        hide_parameters=True,
    )
    admin_id, operator_id, group_id, workspace_id, session_id = (
        uuid4() for _ in range(5)
    )
    access = token_urlsafe(32)
    actor = Actor(
        admin_id, session_id, "admin", "Admin", "local", frozenset(Permission)
    )
    operator = Actor(
        operator_id,
        uuid4(),
        "operator",
        "Operator",
        "local",
        frozenset({Permission.SEARCH_READ}),
    )
    source = SourceConfig(
        "legacy",
        "Legacy",
        "https://source.test",
        "basic",
        "login-secret",
        "password-secret",
        "tenant",
        None,
    )
    now = datetime.now(UTC)
    try:
        with admin_engine.begin() as connection:
            connection.exec_driver_sql(f'CREATE SCHEMA "{schema}"')
            connection.exec_driver_sql(f'SET LOCAL search_path TO "{schema}"')
            for number in range(1, 5):
                connection.exec_driver_sql((SQL_DIR / f"{number:03}.sql").read_text())
        with Session(sync_engine) as db:
            db.add_all(
                [
                    AuthUser(
                        id=admin_id,
                        login="admin",
                        login_key="admin",
                        display_name="Admin",
                        provider="local",
                        is_active=True,
                        revision=1,
                    ),
                    AuthUser(
                        id=operator_id,
                        login="operator",
                        login_key="operator",
                        display_name="Operator",
                        provider="local",
                        is_active=True,
                        revision=1,
                    ),
                    AuthGroup(
                        id=group_id,
                        name="Group",
                        name_key="group",
                        provider="local",
                        revision=1,
                    ),
                ]
            )
            db.flush()
            db.add_all(
                [
                    AuthUserRole(user_id=admin_id, role_id=ADMIN_ROLE_ID),
                    AuthMembership(user_id=operator_id, group_id=group_id),
                    AuthSession(
                        id=session_id,
                        user_id=admin_id,
                        access_digest=token_digest(access),
                        refresh_digest="f" * 64,
                        created_at=now,
                        access_expires_at=now + timedelta(minutes=10),
                        expires_at=now + timedelta(hours=1),
                    ),
                    SavedWorkspace(
                        id=workspace_id,
                        revision=1,
                        created_at=now,
                        updated_at=now,
                        workspace={"title": "Synthetic", "sourceId": "legacy"},
                        owner_id=None,
                    ),
                ]
            )
            db.flush()
            assert seed_runtime(db, (source,), admin_id)
            db.commit()
        with Session(sync_engine) as db:
            assert not seed_runtime(db, (), operator_id)
            db.commit()
            stored = db.get(SearchSource, "legacy")
            workspace = db.get(SavedWorkspace, workspace_id)
            assert stored is not None and workspace is not None
            assert (
                stored.login_secret is not None
                and "login-secret" not in stored.login_secret
            )
            assert (
                stored.password_secret is not None
                and "password-secret" not in stored.password_secret
            )
            assert workspace.id == workspace_id and workspace.owner_id == admin_id
            assert workspace.workspace == {"title": "Synthetic", "sourceId": "legacy"}

        async def exercise_and_close() -> None:
            try:
                await _exercise(
                    async_engine,
                    actor,
                    operator,
                    access,
                    group_id,
                    workspace_id,
                    key,
                    monkeypatch,
                )
            finally:
                await async_engine.dispose()

        asyncio.run(exercise_and_close())
    finally:
        sync_engine.dispose()
        with admin_engine.begin() as connection:
            connection.exec_driver_sql(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE')
        admin_engine.dispose()


async def _exercise(
    engine, actor, operator, access, group_id, workspace_id, key, monkeypatch
) -> None:
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with sessions() as db:
        snapshot = await load_runtime(db)
        assert snapshot.revision == 1
        assert snapshot.sources[0].id == "legacy"
        assert snapshot.sources[0].password == "password-secret"
        assert await allowed_source_ids(db, actor) is None
        assert await allowed_source_ids(db, operator) == set()
        public = await admin_snapshot(db, actor)
        assert "login-secret" not in str(public) and "password-secret" not in str(
            public
        )
        assert isinstance(public["sources"], list)
        assert (
            public["sources"][0]["has_login"] and public["sources"][0]["has_password"]
        )
        grants_only = await admin_snapshot(
            db, replace(actor, permissions=frozenset({Permission.SOURCE_GRANT}))
        )
        assert grants_only["settings"] is None and grants_only["recipients"] is not None
        assert isinstance(grants_only["sources"], list)
        assert "base_url" not in grants_only["sources"][0]
        settings_only = await admin_snapshot(
            db, replace(actor, permissions=frozenset({Permission.SETTINGS_MANAGE}))
        )
        assert settings_only["sources"] == [] and settings_only["recipients"] is None
    grant = AdminMutation(
        entity="source",
        operation="set_grants",
        id="legacy",
        revision=1,
        payload={"user_ids": [str(operator.user_id)], "group_ids": [str(group_id)]},
    )
    async with sessions() as db:
        assert (await mutate(db, actor, grant, access))["revision"] == 2
    async with sessions() as db:
        assert await runtime_revision(db) == 2
        assert await allowed_source_ids(db, operator) == {"legacy"}
    grant = AdminMutation(
        entity="source",
        operation="set_grants",
        id="legacy",
        revision=2,
        payload={"user_ids": [], "group_ids": [str(group_id)]},
    )
    async with sessions() as db:
        await mutate(db, actor, grant, access)
    async with sessions() as db:
        assert await allowed_source_ids(db, operator) == {"legacy"}
        await db.execute(
            delete(AuthMembership).where(AuthMembership.user_id == operator.user_id)
        )
        await db.commit()
    async with sessions() as db:
        assert await allowed_source_ids(db, operator) == set()

    async def change(name):
        async with sessions() as db:
            try:
                return await mutate(
                    db,
                    actor,
                    AdminMutation(
                        entity="source",
                        operation="update",
                        id="legacy",
                        revision=3,
                        payload={"name": name},
                    ),
                    access,
                )
            except AdminFailure as error:
                await db.rollback()
                return error

    outcomes = await asyncio.gather(change("A"), change("B"))
    assert sum(isinstance(item, dict) for item in outcomes) == 1
    assert [item.code for item in outcomes if isinstance(item, AdminFailure)] == [
        "SOURCE_REVISION"
    ]

    monkeypatch.setattr(
        settings, "VUI_AUTH_SECRET_KEY", Fernet.generate_key().decode("ascii")
    )
    async with sessions() as db:
        with pytest.raises(SourceConfigurationError):
            await load_runtime(db)
        with pytest.raises(SourceConfigurationError):
            await mutate(
                db,
                actor,
                AdminMutation(
                    entity="source",
                    operation="update",
                    id="legacy",
                    revision=4,
                    payload={"password": "new-secret"},
                ),
                access,
            )
        await db.rollback()
    monkeypatch.setattr(settings, "VUI_AUTH_SECRET_KEY", key)
    async with sessions() as db:
        assert (await load_runtime(db)).sources[0].password == "password-secret"
        with pytest.raises(AdminFailure, match="SOURCE_IN_USE"):
            await mutate(
                db,
                actor,
                AdminMutation(
                    entity="source", operation="delete", id="legacy", revision=4
                ),
                access,
            )
        await db.rollback()
        await db.execute(
            delete(SavedWorkspace).where(SavedWorkspace.id == workspace_id)
        )
        await db.commit()
    async with sessions() as db:
        await db.execute(
            delete(AuthUserRole).where(AuthUserRole.user_id == actor.user_id)
        )
        await db.commit()
    async with sessions() as db:
        with pytest.raises(AdminFailure, match="AUTH_FORBIDDEN"):
            await mutate(
                db,
                actor,
                AdminMutation(
                    entity="source", operation="delete", id="legacy", revision=4
                ),
                access,
            )
        await db.rollback()
        db.add(AuthUserRole(user_id=actor.user_id, role_id=ADMIN_ROLE_ID))
        await db.commit()
    async with sessions() as db:
        await mutate(
            db,
            actor,
            AdminMutation(entity="source", operation="delete", id="legacy", revision=4),
            access,
        )
    async with sessions() as db:
        deleted = await db.get(SearchSource, "legacy")
        assert deleted is not None and deleted.deleted
        assert deleted.login_secret is None and deleted.password_secret is None
        assert (await load_runtime(db)).sources == ()
        previous_revision = await runtime_revision(db)
        assert previous_revision is not None
        read = await admin_snapshot(db, actor)
        assert isinstance(read["settings"], dict)
        limits = dict(read["settings"]["values"])
    async with sessions() as db:
        created = await mutate(
            db,
            actor,
            AdminMutation(
                entity="source",
                operation="create",
                payload={
                    "name": "New connection",
                    "base_url": "https://new-source.test",
                    "auth_kind": "none",
                },
            ),
            access,
        )
        assert created["id"] != "legacy"
    async with sessions() as db:
        assert await allowed_source_ids(db, operator) == set()
        assert await runtime_revision(db) == previous_revision + 1
        assert (await load_runtime(db)).sources[0].id == created["id"]
        invalid_limits = {**limits, "max_concurrent": 4, "max_queued": None}
        with pytest.raises(ValidationError):
            await mutate(
                db,
                actor,
                AdminMutation(
                    entity="settings",
                    operation="update",
                    revision=1,
                    payload=invalid_limits,
                ),
                access,
            )
        await db.rollback()
        result = await mutate(
            db,
            actor,
            AdminMutation(
                entity="settings",
                operation="update",
                revision=1,
                payload={**limits, "max_page_offset": 100},
            ),
            access,
        )
        assert result["revision"] == 2
    async with sessions() as db:
        updated = await load_runtime(db)
        assert updated.revision == previous_revision + 2
        assert updated.limits["max_page_offset"] == 100
        with pytest.raises(AdminFailure, match="SOURCE_REVISION"):
            await mutate(
                db,
                actor,
                AdminMutation(
                    entity="settings", operation="update", revision=1, payload=limits
                ),
                access,
            )
        await db.rollback()

    @asynccontextmanager
    async def request_database(**_kwargs):
        async with sessions() as db:
            yield db

    monkeypatch.setattr(db_middleware, "lamb_db_context", request_database)
    monkeypatch.setattr(settings, "VUI_AUTH_ENABLED", True)
    monkeypatch.setattr(settings, "VUI_AUTH_ORIGIN", "http://testserver")
    transport = httpx.ASGITransport(app=create_app())
    async with httpx.AsyncClient(
        transport=transport, base_url="http://testserver"
    ) as client:
        client.cookies.set(ACCESS_COOKIE, access)
        read = await client.get("/api/v1/admin/search")
        assert read.status_code == 200 and read.headers["cache-control"] == "no-store"
        assert "password-secret" not in read.text and "login-secret" not in read.text
        new_source = read.json()["sources"][0]
        mutation = {
            "entity": "source",
            "operation": "update",
            "id": new_source["id"],
            "revision": new_source["revision"],
            "payload": {"name": "Changed over HTTP"},
        }
        changed = await client.post(
            "/api/v1/admin/search", headers={"X-VUI-Request": "1"}, json=mutation
        )
        assert changed.status_code == 200 and changed.json()["revision"] == 2
        conflict = await client.post(
            "/api/v1/admin/search", headers={"X-VUI-Request": "1"}, json=mutation
        )
        assert conflict.status_code == 409
        assert conflict.json()["error_details"]["code"] == "SOURCE_REVISION"
