"""Verify the combined administrator bootstrap and legacy import on PostgreSQL."""

import json
import os
import runpy
from collections.abc import Iterator
from io import StringIO
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from cryptography.fernet import Fernet
from django.conf import settings
from django.contrib.auth.hashers import check_password
from django.core.management import call_command
from django.core.management.base import CommandError
from lamb.management.base import LambCommand
from sqlalchemy import Engine, create_engine, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from migrations.management.commands.auth_activate import Command as ActivateCommand
from migrations.management.commands.auth_bootstrap import Command as BootstrapCommand
from migrations.management.commands.migrations_apply import Command as MigrateCommand
from migrations.utils import ensure_migration_table, migrations_apply
from modules.auth.models import AuthUser, AuthUserRole
from modules.auth.policy import ADMIN_ROLE_ID
from modules.core.models import Migration, SavedWorkspace
from modules.search.source_config import decrypt_secret
from modules.search.source_models import SearchSettings, SearchSource

SQL_DIR = Path(__file__).resolve().parents[1] / "migrations" / "sql"
DOCUMENT = {"title": "Legacy workspace", "sourceId": "legacy"}
ADMIN_PASSWORD = "synthetic-administrator-password"
SOURCE_PASSWORD = "synthetic-source-password"


@pytest.fixture
def postgres_schema() -> Iterator[Engine]:
    """Isolate each scenario from other PostgreSQL integration tests."""
    database_url = os.environ.get("VUI_TEST_AUTH_POSTGRES_URL")
    if not database_url:
        pytest.skip(
            "Set VUI_TEST_AUTH_POSTGRES_URL to a disposable PostgreSQL database"
        )
    url = make_url(database_url).set(drivername="postgresql+psycopg")
    schema = f"test_activation_{uuid4().hex}"
    owner_engine = create_engine(url, hide_parameters=True)
    engine = create_engine(
        url, connect_args={"options": f"-c search_path={schema}"}, hide_parameters=True
    )
    try:
        with owner_engine.begin() as connection:
            connection.exec_driver_sql(f'CREATE SCHEMA "{schema}"')
        yield engine
    finally:
        engine.dispose()
        with owner_engine.begin() as connection:
            connection.exec_driver_sql(f'DROP SCHEMA IF EXISTS "{schema}" CASCADE')
        owner_engine.dispose()


@pytest.fixture
def activation_catalog(
    postgres_schema: Engine,
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[Engine, UUID]:
    """Prepare an old workspace and run the numbered migrations."""
    workspace_id = uuid4()
    monkeypatch.setattr(settings, "VUI_AUTH_SECRET_KEY", Fernet.generate_key().decode())
    monkeypatch.setenv(
        "VUI_SOURCES",
        json.dumps(
            [
                {
                    "id": "legacy",
                    "name": "Legacy source",
                    "base_url": "https://logs.test",
                    "auth_kind": "basic",
                    "login": "synthetic-source-user",
                    "password": SOURCE_PASSWORD,
                }
            ]
        ),
    )
    with postgres_schema.begin() as connection:
        connection.exec_driver_sql((SQL_DIR / "001.sql").read_text())
        connection.execute(
            text("""
                INSERT INTO vui_workspaces (id, revision, created_at, updated_at, workspace)
                VALUES (:id, 7, now(), now(), CAST(:workspace AS jsonb))
            """),
            {"id": workspace_id, "workspace": json.dumps(DOCUMENT)},
        )
    with Session(postgres_schema) as session:
        migrations_apply(session)
    return postgres_schema, workspace_id


def _run_command(
    engine: Engine,
    command_type: type[LambCommand],
    *arguments: str,
    password: str | None = None,
) -> str:
    output = StringIO()
    with Session(engine) as session, pytest.MonkeyPatch.context() as patch:
        patch.setattr(command_type, "db_session", session)
        if password is not None:
            patch.setattr("sys.stdin", StringIO(password))
            arguments += ("--password-stdin",)
        command = command_type(stdout=output)
        call_command(command, *arguments)
    return output.getvalue()


def _seed_conflicting_catalogue(engine: Engine, catalogue: str) -> None:
    with Session(engine) as db, db.begin():
        connection = db.connection()
        connection.exec_driver_sql((SQL_DIR / "001.sql").read_text())
        table = "vui_workspaces"
        if catalogue == "alembic":
            connection.exec_driver_sql(
                "ALTER TABLE vui_workspaces RENAME TO saved_workspaces"
            )
            table = "saved_workspaces"
        elif catalogue == "numbered":
            ensure_migration_table(db)
            db.add_all(
                [
                    Migration(migration_id=1, is_applied=True, file_path="001.py"),
                    Migration(migration_id=4, is_applied=False, file_path="004.py"),
                ]
            )
        for number, title in enumerate(
            ("Legacy name", " legacy name ", "LEGACY NAME", "Legacy name (2)"), start=1
        ):
            connection.execute(
                text(f"""
                    INSERT INTO {table} (id, revision, created_at, updated_at, workspace)
                    VALUES (:id, 7, now(), now(), CAST(:workspace AS jsonb))
                """),
                {
                    "id": UUID(int=number),
                    "workspace": json.dumps(DOCUMENT | {"title": title}),
                },
            )


@pytest.mark.parametrize("catalogue", ("numbered", "unregistered", "alembic"))
def test_migrations_require_explicit_permission_to_rename(
    postgres_schema: Engine, catalogue: str
) -> None:
    """Upgrade historical catalogue shapes and preserve identities."""
    _seed_conflicting_catalogue(postgres_schema, catalogue)
    alembic = catalogue == "alembic"
    for arguments in (("--check-only",), ()):
        with pytest.raises(CommandError, match="require 2 rename") as failure:
            _run_command(postgres_schema, MigrateCommand, *arguments)
        assert "Legacy name" not in str(failure.value)
    with postgres_schema.connect() as connection:
        table = "saved_workspaces" if alembic else "vui_workspaces"
        assert (
            connection.scalar(text(f"SELECT count(*) FROM {table} WHERE revision = 7"))
            == 4
        )
        assert (
            connection.scalar(text("SELECT to_regclass('vui_migrations') IS NULL"))
            == (catalogue != "numbered")
        )
        assert (
            connection.scalar(text("SELECT to_regclass('vui_workspaces') IS NULL"))
            == alembic
        )
        if catalogue == "numbered":
            assert connection.scalar(text("SELECT count(*) FROM vui_migrations")) == 2
            assert connection.scalar(
                text("SELECT is_applied FROM vui_migrations WHERE migration_id = 4")
            ) is False

    output = _run_command(
        postgres_schema, MigrateCommand, "--rename-conflicting-workspaces"
    )
    assert "Renamed 2 workspace(s)" in output
    assert "Pending migrations: none" in _run_command(
        postgres_schema, MigrateCommand, "--check-only"
    )
    _run_command(postgres_schema, MigrateCommand, "--rename-conflicting-workspaces")
    with Session(postgres_schema) as db:
        assert db.scalar(text("SELECT to_regclass('saved_workspaces') IS NULL"))
        assert list(
            db.scalars(select(Migration.migration_id).order_by(Migration.migration_id))
        ) == [
            1,
            2,
            3,
            4,
            5,
        ]
        expected_titles = (
            "Legacy name",
            " legacy name (3)",
            "LEGACY NAME (4)",
            "Legacy name (2)",
        )
        for number, title in enumerate(expected_titles, start=1):
            workspace = db.get(SavedWorkspace, UUID(int=number))
            assert workspace and workspace.workspace == DOCUMENT | {"title": title}
            assert workspace.revision == (8 if number in (2, 3) else 7)
            assert workspace.owner_id is None


def test_migration_rolls_back_adoption_and_renames_on_failure(
    postgres_schema: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Keep schema, records, revisions and registry intact on a failed upgrade."""
    _seed_conflicting_catalogue(postgres_schema, "alembic")
    run_path = runpy.run_path

    def fail_at_ownership(path: str):
        if Path(path).name == "004.py":
            raise RuntimeError("synthetic migration failure")
        return run_path(path)

    monkeypatch.setattr(runpy, "run_path", fail_at_ownership)
    with pytest.raises(RuntimeError, match="synthetic migration failure"):
        _run_command(postgres_schema, MigrateCommand, "--rename-conflicting-workspaces")
    with postgres_schema.connect() as connection:
        assert connection.scalar(text("SELECT to_regclass('vui_migrations') IS NULL"))
        assert connection.scalar(text("SELECT to_regclass('vui_workspaces') IS NULL"))
        assert (
            connection.scalar(
                text("SELECT count(*) FROM saved_workspaces WHERE revision = 7")
            )
            == 4
        )


def test_migration_does_not_choose_between_two_catalogues(
    postgres_schema: Engine,
) -> None:
    """Stop if a nonempty old catalogue would otherwise be ignored."""
    _seed_conflicting_catalogue(postgres_schema, "alembic")
    with postgres_schema.begin() as connection:
        connection.exec_driver_sql((SQL_DIR / "001.sql").read_text())
    with pytest.raises(CommandError, match="Both saved_workspaces and vui_workspaces"):
        _run_command(postgres_schema, MigrateCommand, "--rename-conflicting-workspaces")
    with postgres_schema.connect() as connection:
        assert connection.scalar(text("SELECT count(*) FROM saved_workspaces")) == 4
        assert connection.scalar(text("SELECT count(*) FROM vui_workspaces")) == 0


def test_startup_activation_uses_password_only_to_create_admin(
    activation_catalog, monkeypatch
) -> None:
    """Create an administrator from the startup secret without rotating it later."""
    engine, workspace_id = activation_catalog
    monkeypatch.setattr(settings, "VUI_AUTH_ENABLED", True)
    monkeypatch.setenv("VUI_AUTH_ADMIN_PASSWORD", ADMIN_PASSWORD)
    arguments = ("--login", "admin", "--startup")

    output = _run_command(engine, ActivateCommand, *arguments)
    assert "initialized" in output
    assert ADMIN_PASSWORD not in output
    with Session(engine) as db:
        admin = db.scalars(select(AuthUser)).one()
        assert admin.login == "admin"
        assert admin.password_hash and check_password(
            ADMIN_PASSWORD, admin.password_hash
        )
        assert db.get(AuthUserRole, (admin.id, ADMIN_ROLE_ID)) is not None
        workspace = db.get(SavedWorkspace, workspace_id)
        assert workspace and workspace.owner_id == admin.id
        password_hash = admin.password_hash

    monkeypatch.setenv("VUI_AUTH_ADMIN_PASSWORD", "another-synthetic-password")
    assert "already" in _run_command(engine, ActivateCommand, *arguments)
    monkeypatch.delenv("VUI_AUTH_ADMIN_PASSWORD")
    assert "already" in _run_command(engine, ActivateCommand, *arguments)
    with Session(engine) as db:
        assert db.scalars(select(AuthUser)).one().password_hash == password_hash


def test_startup_activation_requires_a_valid_secret_for_uninitialized_local_auth(
    activation_catalog, monkeypatch
) -> None:
    """Leave the catalogue uninitialized when startup is disabled or lacks a password."""
    engine, _ = activation_catalog
    arguments = ("--login", "admin", "--startup")
    monkeypatch.setenv("VUI_AUTH_ADMIN_PASSWORD", ADMIN_PASSWORD)
    monkeypatch.setattr(settings, "VUI_AUTH_ENABLED", False)
    _run_command(engine, ActivateCommand, *arguments)

    monkeypatch.setattr(settings, "VUI_AUTH_ENABLED", True)
    monkeypatch.delenv("VUI_AUTH_ADMIN_PASSWORD")
    with pytest.raises(CommandError, match="VUI_AUTH_ADMIN_PASSWORD"):
        _run_command(engine, ActivateCommand, *arguments)

    monkeypatch.setenv("VUI_AUTH_ADMIN_PASSWORD", "too-short")
    with pytest.raises(CommandError, match="12–256"):
        _run_command(engine, ActivateCommand, *arguments)
    with Session(engine) as db:
        assert db.scalar(select(AuthUser.id)) is None
        assert db.scalar(select(SearchSettings.activated)) is False


def test_activation_bootstraps_and_imports_once(
    activation_catalog, monkeypatch
) -> None:
    """Create the first administrator and preserve all imported identifiers."""
    engine, workspace_id = activation_catalog
    output = _run_command(
        engine,
        ActivateCommand,
        "--login",
        "Admin",
        "--display-name",
        "Initial owner",
        password=f"{ADMIN_PASSWORD}\n",
    )
    assert "initialized" in output
    assert ADMIN_PASSWORD not in output
    with Session(engine) as db, db.begin():
        owner = db.execute(select(AuthUser)).scalar_one()
        workspace = db.get(SavedWorkspace, workspace_id)
        source = db.get(SearchSource, "legacy")
        state = db.get(SearchSettings, 1)
        assert owner.login_key == "admin" and owner.display_name == "Initial owner"
        assert owner.password_hash and check_password(
            ADMIN_PASSWORD, owner.password_hash
        )
        assert db.get(AuthUserRole, (owner.id, ADMIN_ROLE_ID)) is not None
        assert workspace and workspace.owner_id == owner.id
        assert workspace.revision == 7 and workspace.workspace == DOCUMENT
        assert source and source.password_secret != SOURCE_PASSWORD
        assert decrypt_secret(source.password_secret) == SOURCE_PASSWORD
        assert state and state.activated
        owner_id, runtime_revision = owner.id, state.runtime_revision
        source.name = "Updated source name"
        source.revision = 2

    monkeypatch.setenv("VUI_SOURCES", "unused after activation")
    monkeypatch.setattr(settings, "VUI_AUTH_SECRET_KEY", None)
    assert "already" in _run_command(engine, ActivateCommand, "--login", "different")
    with Session(engine) as db:
        assert db.execute(select(AuthUser.id)).scalar_one() == owner_id
        workspace = db.get(SavedWorkspace, workspace_id)
        assert workspace and workspace.owner_id == owner_id and workspace.revision == 7
        source = db.get(SearchSource, "legacy")
        assert source and source.name == "Updated source name" and source.revision == 2
        state = db.get(SearchSettings, 1)
        assert state and state.runtime_revision == runtime_revision


def test_activation_reuses_existing_administrator(activation_catalog) -> None:
    """Resume a separate bootstrap using its administrator and password."""
    engine, workspace_id = activation_catalog
    _run_command(
        engine, BootstrapCommand, "--login", "admin", password=f"{ADMIN_PASSWORD}\n"
    )
    with pytest.raises(CommandError, match="existing active local Administrator"):
        _run_command(engine, ActivateCommand, "--login", "other")
    with Session(engine) as db:
        state = db.get(SearchSettings, 1)
        assert state and not state.activated
        original = db.execute(select(AuthUser)).scalar_one()
        original_id, original_password = original.id, original.password_hash

    _run_command(engine, ActivateCommand, "--login", "ADMIN")
    with Session(engine) as db:
        owner = db.execute(select(AuthUser)).scalar_one()
        assert owner.id == original_id and owner.password_hash == original_password
        workspace = db.get(SavedWorkspace, workspace_id)
        assert workspace and workspace.owner_id == original_id


def test_activation_rolls_back_administrator_on_import_failure(
    activation_catalog,
) -> None:
    """Keep the account catalogue and workspace ownership intact on SQL failure."""
    engine, workspace_id = activation_catalog
    with Session(engine) as db, db.begin():
        db.add(
            SearchSource(
                id="legacy",
                name="Conflicting source",
                base_url="https://existing.test",
                auth_kind="none",
                revision=1,
                deleted=False,
            )
        )
    with pytest.raises(CommandError, match="Could not initialize local access"):
        _run_command(
            engine, ActivateCommand, "--login", "admin", password=f"{ADMIN_PASSWORD}\n"
        )
    with Session(engine) as db:
        assert db.scalar(select(AuthUser.id)) is None
        assert db.scalar(select(AuthUserRole.user_id)) is None
        workspace = db.get(SavedWorkspace, workspace_id)
        assert workspace and workspace.owner_id is None and workspace.revision == 7
        state = db.get(SearchSettings, 1)
        assert state and not state.activated


def test_activation_checks_key_before_reading_password(
    activation_catalog, monkeypatch
) -> None:
    """Reject a missing deployment key before asking for administrator credentials."""
    engine, _ = activation_catalog
    monkeypatch.setattr(settings, "VUI_AUTH_SECRET_KEY", None)
    with pytest.raises(
        CommandError, match="Source encryption key is missing or invalid"
    ):
        _run_command(engine, ActivateCommand, "--login", "admin")
    with Session(engine) as db:
        assert db.scalar(select(AuthUser.id)) is None
