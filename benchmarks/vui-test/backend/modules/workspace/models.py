"""Object-level workspace assignments."""

from uuid import UUID

from lamb.db.session import DeclarativeBase
from sqlalchemy import CheckConstraint, ForeignKey, String, Uuid
from sqlalchemy.orm import Mapped, mapped_column


class WorkspaceUserGrant(DeclarativeBase):
    """Assign a workspace access level directly to a user."""

    __tablename__ = "vui_workspace_user_grants"
    __table_args__ = (
        CheckConstraint(
            "level IN ('read', 'edit')", name="ck_workspace_user_grant_level"
        ),
    )

    workspace_id: Mapped[UUID] = mapped_column(
        Uuid, ForeignKey("vui_workspaces.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[UUID] = mapped_column(
        Uuid, ForeignKey("vui_auth_users.id", ondelete="CASCADE"), primary_key=True
    )
    level: Mapped[str] = mapped_column(String(8))


class WorkspaceGroupGrant(DeclarativeBase):
    """Assign a workspace access level to a group."""

    __tablename__ = "vui_workspace_group_grants"
    __table_args__ = (
        CheckConstraint(
            "level IN ('read', 'edit')", name="ck_workspace_group_grant_level"
        ),
    )

    workspace_id: Mapped[UUID] = mapped_column(
        Uuid, ForeignKey("vui_workspaces.id", ondelete="CASCADE"), primary_key=True
    )
    group_id: Mapped[UUID] = mapped_column(
        Uuid, ForeignKey("vui_auth_groups.id", ondelete="CASCADE"), primary_key=True
    )
    level: Mapped[str] = mapped_column(String(8))
