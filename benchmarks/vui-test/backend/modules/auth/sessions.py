"""Database-backed local sessions and effective role resolution."""

from asyncio import to_thread
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from functools import cache
from hashlib import sha256
from secrets import token_urlsafe
from unicodedata import normalize
from uuid import UUID, uuid4

from django.contrib.auth.hashers import check_password, make_password
from sqlalchemy import delete, func, null, or_, select, union, union_all, update
from sqlalchemy.ext.asyncio import AsyncSession

from modules.auth.models import (
    AuthGroup,
    AuthGroupRole,
    AuthMembership,
    AuthRole,
    AuthRolePermission,
    AuthSession,
    AuthUser,
    AuthUserRole,
)
from modules.auth.policy import Permission, builtin_permissions

ACCESS_TTL = timedelta(minutes=15)
SESSION_TTL = timedelta(hours=12)
ACCESS_COOKIE = "vui_access"
REFRESH_COOKIE = "vui_refresh"


class SessionChangedError(Exception):
    """Reject the use of cookies belonging to a different session."""


@dataclass(frozen=True, slots=True)
class Actor:
    """Identify an active authenticated session and its current permissions."""

    user_id: UUID
    session_id: UUID
    login: str
    display_name: str
    provider: str
    permissions: frozenset[Permission]


@dataclass(frozen=True, slots=True, repr=False)
class IssuedSession:
    """Carry rotated cookie values to the response boundary."""

    actor: Actor
    access: str
    refresh: str
    access_expires_at: datetime
    expires_at: datetime


def identity_key(value: str) -> str:
    """Return the normalized comparison key for a login or local name."""
    return normalize("NFKC", value.strip()).casefold()


def token_digest(value: str | None) -> str | None:
    """Hash a correctly shaped opaque cookie value."""
    if not value or len(value) != 43 or not value.isascii():
        return None
    if not all(char.isalnum() or char in "-_" for char in value):
        return None
    return sha256(value.encode("ascii")).hexdigest()


def _new_token() -> tuple[str, str]:
    value = token_urlsafe(32)
    return value, sha256(value.encode("ascii")).hexdigest()


@cache
def _dummy_hash() -> str:
    return make_password(token_urlsafe(32))


def _verify_password(password: str, stored: str | None) -> bool:
    # Perform a password check for absent and disabled users as well.
    dummy = _dummy_hash()
    valid = check_password(password, stored or dummy)
    return valid and stored is not None


async def effective_permissions(
    db: AsyncSession, user_id: UUID
) -> frozenset[Permission]:
    """Combine direct and group role grants from the primary database."""
    role_ids = union(
        select(AuthUserRole.role_id).where(AuthUserRole.user_id == user_id),
        select(AuthGroupRole.role_id)
        .join(AuthMembership, AuthMembership.group_id == AuthGroupRole.group_id)
        .where(AuthMembership.user_id == user_id),
    ).subquery()
    rows = await db.execute(
        select(AuthRole.builtin, AuthRolePermission.permission)
        .join(role_ids, role_ids.c.role_id == AuthRole.id)
        .outerjoin(AuthRolePermission, AuthRolePermission.role_id == AuthRole.id)
    )
    rights: set[Permission] = set()
    for builtin, permission in rows:
        if builtin is not None:
            rights.update(builtin_permissions(builtin))
        elif permission in Permission:
            rights.add(Permission(permission))
    return frozenset(rights)


async def describe_access(db: AsyncSession, user_id: UUID) -> dict[str, object]:
    """Describe a user's role assignments and their effective permissions."""
    assignments = union_all(
        select(
            AuthUserRole.role_id,
            null().label("group_id"),
            null().label("group_name"),
        ).where(AuthUserRole.user_id == user_id),
        select(AuthGroupRole.role_id, AuthGroup.id, AuthGroup.name)
        .join(AuthGroup, AuthGroup.id == AuthGroupRole.group_id)
        .join(AuthMembership, AuthMembership.group_id == AuthGroup.id)
        .where(AuthMembership.user_id == user_id),
    ).subquery()
    rows = await db.execute(
        select(
            AuthRole.id,
            AuthRole.name,
            AuthRole.builtin,
            assignments.c.group_id,
            assignments.c.group_name,
            AuthRolePermission.permission,
        )
        .join(assignments, assignments.c.role_id == AuthRole.id)
        .outerjoin(AuthRolePermission, AuthRolePermission.role_id == AuthRole.id)
        .order_by(
            AuthRole.name, AuthRole.id, assignments.c.group_name, assignments.c.group_id
        )
    )
    roles: dict[tuple[UUID, UUID | None, str, str | None], set[Permission]] = {}
    for role_id, name, builtin, group_id, group_name, permission in rows:
        rights = roles.setdefault((role_id, group_id, name, group_name), set())
        if builtin is not None:
            rights.update(builtin_permissions(builtin))
        elif permission in Permission:
            rights.add(Permission(permission))
    return {
        "permissions": sorted(
            {permission for rights in roles.values() for permission in rights}
        ),
        "roles": [
            {
                "id": str(role_id),
                "name": name,
                "group_id": str(group_id) if group_id else None,
                "group_name": group_name,
                "permissions": sorted(rights),
            }
            for (role_id, group_id, name, group_name), rights in roles.items()
        ],
    }


async def _actor(db: AsyncSession, user: AuthUser, session_id: UUID) -> Actor:
    return Actor(
        user.id,
        session_id,
        user.login,
        user.display_name,
        user.provider,
        await effective_permissions(db, user.id),
    )


async def actor_from_access(db: AsyncSession, access: str | None) -> Actor | None:
    """Resolve an access cookie against a live session and active account."""
    digest = token_digest(access)
    if digest is None:
        return None
    now = datetime.now(UTC)
    row = (
        await db.execute(
            select(AuthUser, AuthSession.id)
            .join(AuthSession, AuthSession.user_id == AuthUser.id)
            .where(
                AuthSession.access_digest == digest,
                AuthSession.access_expires_at > now,
                AuthSession.expires_at > now,
                AuthUser.is_active,
                AuthUser.provider == "local",
            )
        )
    ).one_or_none()
    if row is None:
        return None
    return await _actor(db, row[0], row[1])


async def login(
    db: AsyncSession, login_name: str, password: str
) -> IssuedSession | None:
    """Issue a session for a local account whose password is still current."""
    key = identity_key(login_name)
    credentials = (
        (
            await db.execute(
                select(AuthUser.id, AuthUser.password_hash).where(
                    AuthUser.login_key == key,
                    AuthUser.provider == "local",
                    AuthUser.is_active,
                )
            )
        ).one_or_none()
        if 0 < len(key) <= 256
        else None
    )
    password_hash = credentials[1] if credentials is not None else None
    if (
        not await to_thread(_verify_password, password, password_hash)
        or credentials is None
    ):
        return None

    # Serialize issuance with password changes and account blocking.
    user = await db.scalar(
        select(AuthUser)
        .where(
            AuthUser.id == credentials[0],
            AuthUser.password_hash == password_hash,
            AuthUser.is_active,
        )
        .with_for_update()
    )
    if user is None:
        return None

    now = datetime.now(UTC)
    session_id = uuid4()
    access, access_digest = _new_token()
    refresh, refresh_digest = _new_token()
    access_expiry, expiry = now + ACCESS_TTL, now + SESSION_TTL
    db.add(
        AuthSession(
            id=session_id,
            user_id=user.id,
            access_digest=access_digest,
            refresh_digest=refresh_digest,
            created_at=now,
            access_expires_at=access_expiry,
            expires_at=expiry,
        )
    )
    actor = await _actor(db, user, session_id)
    await db.commit()
    return IssuedSession(actor, access, refresh, access_expiry, expiry)


async def refresh_session(
    db: AsyncSession, refresh: str | None, expected_session: str | None = None
) -> IssuedSession | None:
    """Rotate an unexpired refresh cookie exactly once."""
    previous = token_digest(refresh)
    if previous is None:
        return None
    if expected_session is not None:
        session_id = await db.scalar(
            select(AuthSession.id).where(AuthSession.refresh_digest == previous)
        )
        if session_id is not None and expected_session != str(session_id):
            raise SessionChangedError
    access, access_digest = _new_token()
    replacement, refresh_digest = _new_token()
    now = datetime.now(UTC)
    active_local_users = select(AuthUser.id).where(
        AuthUser.is_active, AuthUser.provider == "local"
    )
    row = (
        await db.execute(
            update(AuthSession)
            .where(
                AuthSession.refresh_digest == previous,
                AuthSession.expires_at > now,
                AuthSession.user_id.in_(active_local_users),
            )
            .values(
                access_digest=access_digest,
                refresh_digest=refresh_digest,
                access_expires_at=func.least(AuthSession.expires_at, now + ACCESS_TTL),
            )
            .returning(
                AuthSession.id,
                AuthSession.user_id,
                AuthSession.access_expires_at,
                AuthSession.expires_at,
            )
        )
    ).one_or_none()
    if row is None:
        return None
    user = await db.get(AuthUser, row[1])
    if user is None or not user.is_active:
        await db.rollback()
        return None
    actor = await _actor(db, user, row[0])
    await db.commit()
    return IssuedSession(actor, access, replacement, row[2], row[3])


async def logout(
    db: AsyncSession,
    access: str | None,
    refresh: str | None,
    expected_session: str | None = None,
) -> None:
    """Revoke the session identified by either of its current cookies."""
    matches = []
    if access_digest := token_digest(access):
        matches.append(AuthSession.access_digest == access_digest)
    if refresh_digest := token_digest(refresh):
        matches.append(AuthSession.refresh_digest == refresh_digest)
    if not matches:
        return
    # Resolve the stable ID before deleting so rotation cannot change the target.
    session_ids = (await db.scalars(select(AuthSession.id).where(or_(*matches)))).all()
    if expected_session is not None and any(
        str(session_id) != expected_session for session_id in session_ids
    ):
        raise SessionChangedError
    if session_ids:
        await db.execute(delete(AuthSession).where(AuthSession.id.in_(session_ids)))
    await db.commit()


async def change_password(
    db: AsyncSession, actor: Actor, current: str, replacement: str
) -> bool:
    """Change the local password and revoke all sessions in one transaction."""
    user = await db.get(AuthUser, actor.user_id)
    old_hash = (
        user.password_hash
        if user and user.is_active and user.provider == "local"
        else None
    )
    if not await to_thread(_verify_password, current, old_hash):
        return False
    new_hash = await to_thread(make_password, replacement)
    changed = await db.scalar(
        update(AuthUser)
        .where(
            AuthUser.id == actor.user_id,
            AuthUser.is_active,
            AuthUser.password_hash == old_hash,
        )
        .values(password_hash=new_hash, revision=AuthUser.revision + 1)
        .returning(AuthUser.id)
    )
    if changed is None:
        return False
    await db.execute(delete(AuthSession).where(AuthSession.user_id == actor.user_id))
    await db.commit()
    return True
