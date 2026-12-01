"""Discover, track, and execute numbered PostgreSQL migrations."""

import logging
import re
import runpy
from contextlib import closing
from pathlib import Path

from lamb.exc import ImproperlyConfiguredError
from sqlalchemy import func, select, text
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from migrations.workspace_catalogue import prepare_workspace_catalogue
from modules.core.models import Migration

logger = logging.getLogger(__name__)
_MIGRATION_LOCK_ID = 0x5655490000000003


class MigrationError(RuntimeError):
    """Report a migration prerequisite without exposing connection details."""


def migrations_discover() -> dict[int, Path]:
    """Return numbered Python migrations in execution order."""
    root = Path(__file__).resolve().parent
    result = {}
    for path in root.glob("*.py"):
        if re.fullmatch(r"\d+\.py", path.name) is None:
            continue
        migration_id = int(path.stem)
        if migration_id in result:
            raise ImproperlyConfiguredError(f"Duplicate migration id: {migration_id}")
        result[migration_id] = path
    return dict(sorted(result.items()))


def ensure_migration_table(db_session: Session) -> None:
    """Create the migration registry before querying mapped records."""
    db_session.execute(
        text("""
        CREATE TABLE IF NOT EXISTS vui_migrations (
            created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
            migration_id INTEGER PRIMARY KEY,
            is_applied BOOLEAN NOT NULL DEFAULT FALSE,
            file_path VARCHAR NOT NULL UNIQUE,
            meta_comment VARCHAR NULL,
            context JSONB NOT NULL DEFAULT '{}'::JSONB
        )
    """)
    )


def _check_database(db_session: Session) -> None:
    """Authenticate and verify that the selected node accepts writes."""
    try:
        read_only = db_session.scalar(text("SHOW transaction_read_only"))
    except OperationalError as error:
        cause = error.orig
        if getattr(cause, "sqlstate", None) in {"28P01", "28000"} or (
            "password authentication failed" in str(cause).lower()
        ):
            raise MigrationError(
                "PostgreSQL rejected the application login. Verify VUI_POSTGRES_USER "
                "and VUI_POSTGRES_PASS against the existing database role."
            ) from None
        raise MigrationError(
            "Could not connect to PostgreSQL for migrations. Check VUI_POSTGRES_HOST, "
            "VUI_POSTGRES_PORT and VUI_POSTGRES_NAME and verify that the database is available."
        ) from None
    if read_only != "off":
        raise MigrationError(
            "The PostgreSQL endpoint is read-only. Select the writable primary for migrations."
        )


def _migration_plan(
    db_session: Session,
) -> tuple[dict[int, Path], dict[int, Migration]]:
    """Compare files in the image with the registry without creating it."""
    files = migrations_discover()
    existing = {}
    if db_session.scalar(text("SELECT to_regclass('vui_migrations') IS NOT NULL")):
        existing = {
            item.migration_id: item for item in db_session.scalars(select(Migration))
        }
    unknown = sorted(
        identifier
        for identifier, item in existing.items()
        if identifier not in files and not item.is_applied
    )
    if unknown:
        identifiers = ", ".join(map(str, unknown))
        raise MigrationError(
            f"Pending migrations are missing from this image: {identifiers}. "
            "Select the backend image for the target release."
        )
    pending = {
        identifier: path
        for identifier, path in files.items()
        if identifier not in existing or not existing[identifier].is_applied
    }
    return pending, existing


def migrations_apply(
    db_session: Session, *, rename_conflicting_workspaces: bool = False
) -> int:
    """Apply pending migrations and record them in one transaction."""
    with db_session.begin():
        _check_database(db_session)
        db_session.execute(select(func.pg_advisory_xact_lock(_MIGRATION_LOCK_ID)))
        pending, existing = _migration_plan(db_session)
        if not pending:
            return 0

        renamed = 0
        if 1 in pending or 4 in pending:
            renamed = prepare_workspace_catalogue(
                db_session, apply=True, rename_conflicts=rename_conflicting_workspaces
            )
        ensure_migration_table(db_session)
        for identifier, path in pending.items():
            logger.info(f"Applying migration {identifier}: {path.name}")
            apply = runpy.run_path(str(path)).get("apply")
            if not callable(apply):
                raise MigrationError(f"{path.name} has no migration entry point.")
            apply(db_session)

            if identifier in existing:
                existing[identifier].is_applied = True
            else:
                comments = [
                    line[5:].strip()
                    for line in path.read_text().splitlines()
                    if line.lower().startswith("meta:")
                ]
                db_session.add(
                    Migration(
                        migration_id=identifier,
                        is_applied=True,
                        file_path=path.name,
                        meta_comment="; ".join(comments) or None,
                        context={},
                    )
                )
    return renamed


def postgres_execute(db_session: Session, sql_file_path: str | Path) -> None:
    """Execute trusted SQL using the current migration transaction."""
    root = Path(__file__).resolve().parent
    sql = (root / sql_file_path).read_text()
    if "COMMIT;" in sql.upper():
        raise ImproperlyConfiguredError(
            "Migration SQL must not contain explicit COMMIT"
        )
    with closing(db_session.connection().connection.cursor()) as cursor:
        cursor.execute(sql)


def migrations_pending(
    db_session: Session, *, check_workspace_catalogue: bool = False
) -> tuple[int, ...]:
    """Read pending migration numbers and optionally check the old catalogue."""
    with db_session.begin():
        _check_database(db_session)
        pending, _ = _migration_plan(db_session)
        if check_workspace_catalogue and (1 in pending or 4 in pending):
            prepare_workspace_catalogue(db_session, apply=False)
        return tuple(pending)
