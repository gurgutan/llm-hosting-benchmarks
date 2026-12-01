"""Shared SQLAlchemy models for VUI."""

from uuid import UUID

from lamb.db.session import DeclarativeBase
from lamb.types.annotations.postgresql import (
    bool_f,
    int_i,
    jsonb,
    str_v,
    timestamp_tz,
    uuid_pk,
)
from sqlalchemy import CheckConstraint, ForeignKey, Uuid, func, text
from sqlalchemy.orm import Mapped, mapped_column


class SavedWorkspace(DeclarativeBase):
    """Persist a workspace configuration independently from search results."""

    __tablename__ = "vui_workspaces"
    __table_args__ = (CheckConstraint("revision > 0", name="ck_workspace_revision"),)

    created_at: Mapped[timestamp_tz]  # ty: ignore[invalid-type-form]
    updated_at: Mapped[timestamp_tz]  # ty: ignore[invalid-type-form]
    id: Mapped[uuid_pk]  # ty: ignore[invalid-type-form]
    revision: Mapped[int_i]  # ty: ignore[invalid-type-form]
    workspace: Mapped[jsonb]  # ty: ignore[invalid-type-form]
    owner_id: Mapped[UUID | None] = mapped_column(
        Uuid, ForeignKey("vui_auth_users.id", ondelete="RESTRICT"), nullable=True
    )


class Migration(DeclarativeBase):
    """Track numbered project migrations applied to PostgreSQL."""

    __tablename__ = "vui_migrations"

    created_at: Mapped[timestamp_tz] = mapped_column(  # ty: ignore[invalid-type-form]
        server_default=func.current_timestamp()
    )
    migration_id: Mapped[int_i] = mapped_column(  # ty: ignore[invalid-type-form]
        primary_key=True
    )
    is_applied: Mapped[bool_f]
    file_path: Mapped[str_v] = mapped_column(  # ty: ignore[invalid-type-form]
        unique=True
    )
    meta_comment: Mapped[str | None]
    context: Mapped[jsonb] = mapped_column(  # ty: ignore[invalid-type-form]
        server_default=text("'{}'::jsonb")
    )
