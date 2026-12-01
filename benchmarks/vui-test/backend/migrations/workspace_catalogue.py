"""Prepare historical workspace catalogues for the ownership migration."""

from collections.abc import Iterable
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.orm import Session

_TITLE_MAX_LENGTH = 4096
_LEGACY_COLUMNS = {
    "id": "uuid",
    "revision": "integer",
    "created_at": "timestamp with time zone",
    "updated_at": "timestamp with time zone",
    "workspace": "jsonb",
}


class WorkspaceMigrationError(RuntimeError):
    """Report a catalogue conflict without disclosing workspace data."""


def prepare_workspace_catalogue(
    db_session: Session, *, apply: bool, rename_conflicts: bool = False
) -> int:
    """Check or prepare the catalogue inside the migration transaction."""
    legacy, current = db_session.execute(
        text("""
        SELECT to_regclass('saved_workspaces') IS NOT NULL,
               to_regclass('vui_workspaces') IS NOT NULL
    """)
    ).one()
    if not legacy and not current:
        return 0

    if legacy and current:
        if apply:
            db_session.execute(text("LOCK TABLE saved_workspaces IN SHARE MODE"))
        if db_session.scalar(text("SELECT EXISTS (SELECT 1 FROM saved_workspaces)")):
            raise WorkspaceMigrationError(
                "Both saved_workspaces and vui_workspaces exist and the legacy "
                "catalogue has records. Reconcile the two catalogues before migrating."
            )

    table = "vui_workspaces" if current else "saved_workspaces"
    if apply:
        db_session.execute(text(f"LOCK TABLE {table} IN SHARE ROW EXCLUSIVE MODE"))
    columns = dict(
        db_session.execute(
            text("""
                SELECT attname, atttypid::regtype::text
                FROM pg_attribute
                WHERE attrelid = to_regclass(:table) AND attnum > 0 AND NOT attisdropped
            """),
            {"table": table},
        )
        .tuples()
        .all()
    )
    if not _LEGACY_COLUMNS.items() <= columns.items():
        raise WorkspaceMigrationError(
            f"Unexpected columns in {table}. Check the target database."
        )

    owner = "owner_id" if "owner_id" in columns else "NULL::uuid"
    conflicts = (
        db_session.execute(
            text(f"""
        SELECT id, title, owner_id, name_key
        FROM (
            SELECT id, created_at, workspace ->> 'title' AS title,
                   {owner} AS owner_id, lower(btrim(workspace ->> 'title')) AS name_key,
                   row_number() OVER (
                       PARTITION BY {owner}, lower(btrim(workspace ->> 'title'))
                       ORDER BY created_at, id
                   ) AS position
            FROM {table}
            WHERE workspace ->> 'title' IS NOT NULL
        ) AS names
        WHERE position > 1
        ORDER BY created_at, id
    """)
        )
        .tuples()
        .all()
    )

    if conflicts and not (apply and rename_conflicts):
        raise WorkspaceMigrationError(
            f"Workspace title conflicts require {len(conflicts)} rename(s). "
            "Resolve the names in the old catalogue or rerun migrations_apply "
            "with --rename-conflicting-workspaces after verifying a backup."
        )
    if apply:
        _rename_workspace_titles(db_session, table, owner, conflicts)
        if not current:
            db_session.execute(
                text("ALTER TABLE saved_workspaces RENAME TO vui_workspaces")
            )
    return len(conflicts)


def _rename_workspace_titles(
    db_session: Session,
    table: str,
    owner: str,
    conflicts: Iterable[tuple[UUID, str, UUID | None, str]],
) -> None:
    """Append available suffixes in the same scope used by the unique indexes."""
    rename = text(f"""
        UPDATE {table} AS target
        SET workspace = jsonb_set(target.workspace, '{{title}}', to_jsonb(CAST(:title AS text)), false),
            revision = target.revision + 1,
            updated_at = CURRENT_TIMESTAMP
        WHERE target.id = :id AND NOT EXISTS (
            SELECT 1 FROM {table}
            WHERE {owner} IS NOT DISTINCT FROM CAST(:owner_id AS uuid)
              AND lower(btrim(workspace ->> 'title')) = lower(btrim(CAST(:title AS text)))
        )
        RETURNING target.id
    """)
    next_numbers: dict[tuple[UUID | None, str], int] = {}
    for identifier, title, owner_id, name_key in conflicts:
        key = (owner_id, name_key)
        number = next_numbers.get(key, 2)
        while True:
            suffix = f" ({number})"
            candidate = title.rstrip(" ")[: _TITLE_MAX_LENGTH - len(suffix)] + suffix
            renamed = db_session.scalar(
                rename, {"id": identifier, "owner_id": owner_id, "title": candidate}
            )
            number += 1
            if renamed is not None:
                next_numbers[key] = number
                break
