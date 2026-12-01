"""Read and initialize the encrypted, versioned search configuration."""

from dataclasses import dataclass
from uuid import UUID

from cryptography.fernet import Fernet, InvalidToken
from django.conf import settings
from sqlalchemy import select, text, union, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session

from modules.auth.models import AuthMembership
from modules.auth.policy import Permission
from modules.auth.sessions import Actor
from modules.core.models import SavedWorkspace
from modules.search.source_models import (
    SOURCE_MUTATION_LOCK,
    SearchSettings,
    SearchSource,
    SourceGroupGrant,
    SourceUserGrant,
)
from modules.search.source_schemas import SearchLimits
from vui.settings import SourceConfig

LIMIT_NAMES = tuple(SearchLimits.model_fields)


class SourceConfigurationError(Exception):
    """Report an unavailable or undecryptable source configuration safely."""


@dataclass(frozen=True, slots=True, repr=False)
class RuntimeConfig:
    """Carry one consistent source and limits snapshot to a worker."""

    revision: int
    sources: tuple[SourceConfig, ...]
    limits: dict[str, int | float | None]

    def __repr__(self) -> str:
        """Avoid exposing source credentials in diagnostic output."""
        return f"RuntimeConfig(revision={self.revision}, sources={len(self.sources)})"


def _cipher() -> Fernet:
    secret = getattr(settings, "VUI_AUTH_SECRET_KEY", None)
    if not isinstance(secret, str):
        raise SourceConfigurationError("Source encryption key is missing or invalid")
    try:
        return Fernet(secret.encode("ascii"))
    except UnicodeError, ValueError:
        raise SourceConfigurationError(
            "Source encryption key is missing or invalid"
        ) from None


def validate_source_encryption_key() -> None:
    """Check that the deployment supplies a valid source encryption key."""
    _cipher()


def encrypt_secret(value: str | None) -> str | None:
    """Encrypt a credential using the deployment-owned application key."""
    if value is None:
        return None
    return _cipher().encrypt(value.encode("utf-8")).decode("ascii")


def decrypt_secret(value: str | None) -> str | None:
    """Decrypt a credential or fail closed without exposing the input."""
    if value is None:
        return None
    try:
        return _cipher().decrypt(value.encode("ascii")).decode("utf-8")
    except InvalidToken, UnicodeError, ValueError:
        raise SourceConfigurationError(
            "Cannot decrypt stored source credentials"
        ) from None


def environment_limits() -> dict[str, int | float | None]:
    """Capture and validate the legacy runtime settings for the initial import."""
    values = {name: getattr(settings, f"VUI_{name.upper()}") for name in LIMIT_NAMES}
    return SearchLimits.model_validate(values).model_dump()


def _new_source(source: SourceConfig) -> SearchSource:
    return SearchSource(
        id=source.id,
        revision=1,
        name=source.name,
        base_url=source.base_url,
        auth_kind=source.auth_kind,
        login_secret=encrypt_secret(source.login),
        password_secret=encrypt_secret(source.password),
        account_id=source.account_id,
        project_id=source.project_id,
        deleted=False,
    )


def seed_runtime(
    db: Session, sources: tuple[SourceConfig, ...], owner_id: UUID
) -> bool:
    """Import source IDs and workspace ownership once within the caller's transaction."""
    db.execute(
        text("SELECT pg_advisory_xact_lock(:key)"), {"key": SOURCE_MUTATION_LOCK}
    )
    state = db.scalar(
        select(SearchSettings).where(SearchSettings.id == 1).with_for_update()
    )
    if state is None:
        raise SourceConfigurationError("Search settings migration is missing")
    if state.activated:
        return False
    validate_source_encryption_key()
    state.limits = environment_limits()
    for source in sources:
        db.add(_new_source(source))
    db.execute(
        update(SavedWorkspace)
        .where(SavedWorkspace.owner_id.is_(None))
        .values(owner_id=owner_id)
    )
    state.runtime_revision += 1
    state.activated = True
    db.flush()
    return True


async def runtime_revision(db: AsyncSession) -> int | None:
    """Read the current primary revision, or None before the first import."""
    return await db.scalar(
        select(SearchSettings.runtime_revision).where(
            SearchSettings.id == 1, SearchSettings.activated.is_(True)
        )
    )


async def load_runtime(db: AsyncSession) -> RuntimeConfig:
    """Read all sources and limits in one database statement and snapshot."""
    rows = (
        await db.execute(
            select(SearchSettings.runtime_revision, SearchSettings.limits, SearchSource)
            .outerjoin(SearchSource, SearchSource.deleted.is_(False))
            .where(SearchSettings.id == 1, SearchSettings.activated.is_(True))
            .order_by(SearchSource.position)
            .execution_options(populate_existing=True)
        )
    ).all()
    if not rows:
        raise SourceConfigurationError("Search configuration is not activated")
    _cipher()
    revision, limits, _ = rows[0]
    try:
        parsed_limits = SearchLimits.model_validate(limits).model_dump()
    except ValueError:
        raise SourceConfigurationError("Stored search limits are invalid") from None
    sources = tuple(
        SourceConfig(
            id=source.id,
            name=source.name,
            base_url=source.base_url,
            auth_kind=source.auth_kind,
            login=decrypt_secret(source.login_secret),
            password=decrypt_secret(source.password_secret),
            account_id=source.account_id,
            project_id=source.project_id,
        )
        for _, _, source in rows
        if source is not None
    )
    if any(
        source.auth_kind == "basic" and (not source.login or not source.password)
        for source in sources
    ):
        raise SourceConfigurationError("Stored source credentials are incomplete")
    return RuntimeConfig(revision=revision, sources=sources, limits=parsed_limits)


async def allowed_source_ids(db: AsyncSession, actor: Actor | None) -> set[str] | None:
    """Combine current user and group grants; None means unrestricted sources."""
    if actor is None:
        return set()
    if Permission.SOURCE_ALL in actor.permissions:
        return None
    direct = select(SourceUserGrant.source_id).where(
        SourceUserGrant.user_id == actor.user_id
    )
    groups = (
        select(SourceGroupGrant.source_id)
        .join(AuthMembership, AuthMembership.group_id == SourceGroupGrant.group_id)
        .where(AuthMembership.user_id == actor.user_id)
    )
    assigned = union(direct, groups).subquery()
    return set(
        (
            await db.scalars(
                select(SearchSource.id)
                .join(assigned, assigned.c.source_id == SearchSource.id)
                .where(SearchSource.deleted.is_(False))
            )
        ).all()
    )
