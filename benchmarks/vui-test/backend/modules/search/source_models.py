"""Persist search configuration and source access independently of events."""

from uuid import UUID

from lamb.db.session import DeclarativeBase
from sqlalchemy import BigInteger, Boolean, ForeignKey, Identity, Integer, String, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.types import Uuid

SOURCE_MUTATION_LOCK = 0x5655490000000002


class SearchSettings(DeclarativeBase):
    """Store the activation marker and versioned search limits."""

    __tablename__ = "vui_search_settings"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    activated: Mapped[bool] = mapped_column(Boolean)
    revision: Mapped[int] = mapped_column(Integer)
    runtime_revision: Mapped[int] = mapped_column(BigInteger)
    limits: Mapped[dict] = mapped_column(JSONB)


class SearchSource(DeclarativeBase):
    """Keep a stable source identity, including after its deletion."""

    __tablename__ = "vui_search_sources"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    position: Mapped[int] = mapped_column(BigInteger, Identity())
    revision: Mapped[int] = mapped_column(Integer)
    name: Mapped[str] = mapped_column(String(100))
    base_url: Mapped[str] = mapped_column(Text)
    auth_kind: Mapped[str] = mapped_column(String(8))
    login_secret: Mapped[str | None] = mapped_column(Text)
    password_secret: Mapped[str | None] = mapped_column(Text)
    account_id: Mapped[str | None] = mapped_column(Text)
    project_id: Mapped[str | None] = mapped_column(Text)
    deleted: Mapped[bool] = mapped_column(Boolean)


class SourceUserGrant(DeclarativeBase):
    """Grant a user access to a source."""

    __tablename__ = "vui_source_user_grants"

    source_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("vui_search_sources.id"), primary_key=True
    )
    user_id: Mapped[UUID] = mapped_column(
        Uuid, ForeignKey("vui_auth_users.id", ondelete="CASCADE"), primary_key=True
    )


class SourceGroupGrant(DeclarativeBase):
    """Grant a group access to a source."""

    __tablename__ = "vui_source_group_grants"

    source_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("vui_search_sources.id"), primary_key=True
    )
    group_id: Mapped[UUID] = mapped_column(
        Uuid, ForeignKey("vui_auth_groups.id", ondelete="CASCADE"), primary_key=True
    )
