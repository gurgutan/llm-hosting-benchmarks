"""SQLAlchemy models for authentication and role assignments."""

from datetime import datetime
from uuid import UUID

from lamb.db.session import DeclarativeBase
from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
    Uuid,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column


class AuthUser(DeclarativeBase):
    """Store a user identity and its local authentication state."""

    __tablename__ = "vui_auth_users"
    __table_args__ = (
        UniqueConstraint("provider", "login_key", name="uq_auth_users_provider_login"),
        CheckConstraint("revision > 0", name="ck_auth_users_revision"),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    login: Mapped[str] = mapped_column(String(128))
    login_key: Mapped[str] = mapped_column(String(256))
    display_name: Mapped[str] = mapped_column(String(128))
    provider: Mapped[str] = mapped_column(String(64), server_default=text("'local'"))
    password_hash: Mapped[str | None] = mapped_column(String(512))
    is_active: Mapped[bool] = mapped_column(Boolean, server_default=text("true"))
    revision: Mapped[int] = mapped_column(Integer, server_default=text("1"))


class AuthGroup(DeclarativeBase):
    """Store a group identity independently from assigned roles."""

    __tablename__ = "vui_auth_groups"
    __table_args__ = (
        UniqueConstraint("provider", "name_key", name="uq_auth_groups_provider_name"),
        CheckConstraint("revision > 0", name="ck_auth_groups_revision"),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    name: Mapped[str] = mapped_column(String(128))
    name_key: Mapped[str] = mapped_column(String(256))
    provider: Mapped[str] = mapped_column(String(64), server_default=text("'local'"))
    revision: Mapped[int] = mapped_column(Integer, server_default=text("1"))


class AuthRole(DeclarativeBase):
    """Store a built-in or administrator-defined role."""

    __tablename__ = "vui_auth_roles"
    __table_args__ = (
        CheckConstraint("revision > 0", name="ck_auth_roles_revision"),
        CheckConstraint(
            "builtin IN ('administrator', 'operator')", name="ck_auth_roles_builtin"
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    name: Mapped[str] = mapped_column(String(128))
    name_key: Mapped[str] = mapped_column(String(256), unique=True)
    description: Mapped[str] = mapped_column(String(512), server_default=text("''"))
    builtin: Mapped[str | None] = mapped_column(String(32), unique=True)
    revision: Mapped[int] = mapped_column(Integer, server_default=text("1"))


class AuthMembership(DeclarativeBase):
    """Associate a user with a group."""

    __tablename__ = "vui_auth_memberships"
    __table_args__ = (Index("ix_vui_auth_memberships_group_id", "group_id"),)

    user_id: Mapped[UUID] = mapped_column(
        Uuid, ForeignKey("vui_auth_users.id", ondelete="CASCADE"), primary_key=True
    )
    group_id: Mapped[UUID] = mapped_column(
        Uuid, ForeignKey("vui_auth_groups.id", ondelete="CASCADE"), primary_key=True
    )


class AuthUserRole(DeclarativeBase):
    """Assign a role directly to a user."""

    __tablename__ = "vui_auth_user_roles"
    __table_args__ = (Index("ix_vui_auth_user_roles_role_id", "role_id"),)

    user_id: Mapped[UUID] = mapped_column(
        Uuid, ForeignKey("vui_auth_users.id", ondelete="CASCADE"), primary_key=True
    )
    role_id: Mapped[UUID] = mapped_column(
        Uuid, ForeignKey("vui_auth_roles.id", ondelete="RESTRICT"), primary_key=True
    )


class AuthGroupRole(DeclarativeBase):
    """Assign a role to a group."""

    __tablename__ = "vui_auth_group_roles"
    __table_args__ = (Index("ix_vui_auth_group_roles_role_id", "role_id"),)

    group_id: Mapped[UUID] = mapped_column(
        Uuid, ForeignKey("vui_auth_groups.id", ondelete="CASCADE"), primary_key=True
    )
    role_id: Mapped[UUID] = mapped_column(
        Uuid, ForeignKey("vui_auth_roles.id", ondelete="RESTRICT"), primary_key=True
    )


class AuthRolePermission(DeclarativeBase):
    """Assign an application permission to an additional role."""

    __tablename__ = "vui_auth_role_permissions"
    __table_args__ = (Index("ix_vui_auth_role_permissions_permission", "permission"),)

    role_id: Mapped[UUID] = mapped_column(
        Uuid, ForeignKey("vui_auth_roles.id", ondelete="CASCADE"), primary_key=True
    )
    permission: Mapped[str] = mapped_column(String(128), primary_key=True)


class AuthSession(DeclarativeBase):
    """Store token digests and expiration boundaries for a user session."""

    __tablename__ = "vui_auth_sessions"
    __table_args__ = (
        Index("ix_vui_auth_sessions_user_id", "user_id"),
        CheckConstraint(
            "access_expires_at > created_at", name="ck_auth_sessions_access_expiry"
        ),
        CheckConstraint("expires_at > created_at", name="ck_auth_sessions_expiry"),
        CheckConstraint(
            "access_expires_at <= expires_at", name="ck_auth_sessions_expiry_order"
        ),
    )

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True)
    user_id: Mapped[UUID] = mapped_column(
        Uuid, ForeignKey("vui_auth_users.id", ondelete="CASCADE")
    )
    access_digest: Mapped[str] = mapped_column(String(64), unique=True)
    refresh_digest: Mapped[str] = mapped_column(String(64), unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    access_expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
