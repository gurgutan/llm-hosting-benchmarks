"""Bound local password checks across workers using the primary database."""

from datetime import datetime, timedelta
from hashlib import sha256
from math import ceil

from lamb.db.session import DeclarativeBase
from sqlalchemy import (
    CheckConstraint,
    DateTime,
    Index,
    Integer,
    String,
    delete,
    func,
    select,
)
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from modules.auth.sessions import identity_key

WINDOW = timedelta(minutes=1)
LOGIN_LIMIT = 10
GLOBAL_LIMIT = 120
_CLEANUP_BATCH = 16
_GLOBAL_KEY = "global"


class AuthLoginLimit(DeclarativeBase):
    """Persist the shared global and normalized-login attempt windows."""

    __tablename__ = "vui_auth_login_limits"
    __table_args__ = (
        CheckConstraint(
            "bucket_key = 'global' OR bucket_key ~ '^login:[0-9a-f]{64}$'",
            name="ck_auth_login_limit_key",
        ),
        CheckConstraint("attempts >= 0", name="ck_auth_login_limit_attempts"),
        Index("ix_auth_login_limits_expiry", "expires_at"),
    )

    bucket_key: Mapped[str] = mapped_column(String(70), primary_key=True)
    attempts: Mapped[int] = mapped_column(Integer)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


def _login_bucket_key(login_name: str) -> str:
    key = identity_key(login_name).encode("utf-8", errors="surrogatepass")
    return f"login:{sha256(key).hexdigest()}"


def _is_limited(bucket: AuthLoginLimit | None, limit: int, now: datetime) -> bool:
    return bucket is not None and bucket.expires_at > now and bucket.attempts >= limit


async def _cleanup(db: AsyncSession, now: datetime) -> None:
    expired = (
        select(AuthLoginLimit.bucket_key)
        .where(
            AuthLoginLimit.bucket_key != _GLOBAL_KEY, AuthLoginLimit.expires_at <= now
        )
        .order_by(AuthLoginLimit.expires_at)
        .limit(_CLEANUP_BATCH)
    )
    await db.execute(
        delete(AuthLoginLimit)
        .where(AuthLoginLimit.bucket_key.in_(expired))
        .execution_options(synchronize_session="fetch")
    )


async def reserve_login_attempt(db: AsyncSession, login_name: str) -> int | None:
    """Commit a password-check reservation or return seconds until it can retry.

    Call with a clean request session before looking up or checking credentials.
    The function commits on both allowed and denied attempts; database errors
    propagate so that an unavailable limiter cannot allow a password check.
    """
    # The global row serializes both counters. Read database time after acquiring
    # the lock so waiting requests cannot reuse an earlier transaction timestamp.
    global_bucket = (
        await db.execute(
            select(AuthLoginLimit)
            .where(AuthLoginLimit.bucket_key == _GLOBAL_KEY)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one()
    now = (await db.execute(select(func.clock_timestamp()))).scalar_one()
    await _cleanup(db, now)
    key = _login_bucket_key(login_name)
    login_bucket = await db.scalar(
        select(AuthLoginLimit)
        .where(AuthLoginLimit.bucket_key == key)
        .execution_options(populate_existing=True)
    )
    exhausted = [
        bucket
        for bucket, limit in (
            (global_bucket, GLOBAL_LIMIT),
            (login_bucket, LOGIN_LIMIT),
        )
        if bucket is not None and _is_limited(bucket, limit, now)
    ]
    if exhausted:
        retry_after = max(
            ceil((bucket.expires_at - now).total_seconds()) for bucket in exhausted
        )
        await db.commit()
        return retry_after

    if global_bucket.expires_at <= now:
        global_bucket.attempts = 0
        global_bucket.expires_at = now + WINDOW
    global_bucket.attempts += 1
    if login_bucket is None:
        login_bucket = AuthLoginLimit(
            bucket_key=key, attempts=0, expires_at=now + WINDOW
        )
        db.add(login_bucket)
    elif login_bucket.expires_at <= now:
        login_bucket.attempts = 0
        login_bucket.expires_at = now + WINDOW
    login_bucket.attempts += 1
    await db.commit()
    return None
