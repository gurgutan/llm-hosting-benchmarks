"""Opt-in shared login limit checks against a migrated disposable PostgreSQL."""

import asyncio
import multiprocessing
import os
from contextlib import asynccontextmanager
from uuid import uuid4

import pytest
from sqlalchemy import delete, func, insert, select, text, update
from sqlalchemy.engine import make_url
from sqlalchemy.exc import NoResultFound
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from modules.auth.login_limit import (
    AuthLoginLimit,
    _login_bucket_key,
    reserve_login_attempt,
)


@pytest.fixture
def postgres_url() -> str:
    """Return an explicitly opted-in migrated disposable database URL."""
    url = os.environ.get("VUI_TEST_AUTH_POSTGRES_URL")
    if not url:
        pytest.skip("Set VUI_TEST_AUTH_POSTGRES_URL to a migrated disposable database")
    return url


async def _reset(sessions) -> None:
    async with sessions() as db:
        await db.execute(
            delete(AuthLoginLimit).where(AuthLoginLimit.bucket_key != "global")
        )
        await db.execute(
            update(AuthLoginLimit)
            .where(AuthLoginLimit.bucket_key == "global")
            .values(attempts=0, expires_at=func.clock_timestamp())
        )
        await db.commit()


@asynccontextmanager
async def _workers(database_url: str):
    url = make_url(database_url).set(drivername="postgresql+asyncpg")
    engines = [create_async_engine(url, hide_parameters=True) for _ in range(2)]
    sessions = [
        async_sessionmaker(engine, expire_on_commit=False) for engine in engines
    ]
    try:
        await _reset(sessions[0])
        yield sessions
    finally:
        try:
            await _reset(sessions[0])
        finally:
            for engine in engines:
                await engine.dispose()


def _worker_process(database_url: str, login: str, barrier, results) -> None:
    """Send simultaneous requests from an independent worker process."""

    async def run() -> list[int | None]:
        url = make_url(database_url).set(drivername="postgresql+asyncpg")
        engine = create_async_engine(url, hide_parameters=True)
        sessions = async_sessionmaker(engine, expire_on_commit=False)
        try:
            await asyncio.to_thread(barrier.wait, 25)

            async def attempt() -> int | None:
                async with sessions() as db:
                    result = await reserve_login_attempt(db, login)
                    await db.rollback()
                    return result

            return await asyncio.gather(*(attempt() for _ in range(10)))
        finally:
            await engine.dispose()

    results.put(asyncio.run(run()))


def test_limit_is_shared_by_processes_and_survives_rollback(postgres_url: str) -> None:
    """Two real processes jointly reserve only ten checks for one login."""

    async def run() -> None:
        async with _workers(postgres_url) as workers:
            login = f"synthetic-{uuid4().hex}"
            context = multiprocessing.get_context("spawn")
            barrier, results = context.Barrier(2), context.Queue()
            processes = [
                context.Process(
                    target=_worker_process,
                    args=(postgres_url, spelling, barrier, results),
                )
                for spelling in (f"  {login.upper()} ", login)
            ]
            try:
                for process in processes:
                    process.start()
                for process in processes:
                    process.join(40)
                    assert process.exitcode == 0
                reports = [results.get(timeout=5) for _ in processes]
                reservations = [result for values in reports for result in values]
                assert reservations.count(None) == 10
                assert all(
                    1 <= result <= 60 for result in reservations if result is not None
                )
            finally:
                for process in processes:
                    if process.is_alive():
                        process.terminate()
                        process.join()
                results.close()

            async with workers[1]() as db:
                buckets = (await db.execute(select(AuthLoginLimit))).scalars().all()
                by_key = {bucket.bucket_key: bucket.attempts for bucket in buckets}
                assert by_key == {"global": 10, _login_bucket_key(login): 10}
                assert all(login not in key for key in by_key)
                assert await reserve_login_attempt(db, f"{login}-another") is None
            async with workers[0]() as db:
                assert (await db.get(AuthLoginLimit, "global")).attempts == 11

    asyncio.run(run())


def test_global_limit_bounds_independent_logins(postgres_url: str) -> None:
    """Concurrent distinct logins cannot bypass the shared global budget."""

    async def run() -> None:
        async with _workers(postgres_url) as workers:
            name = uuid4().hex
            barrier = asyncio.Barrier(140)

            async def attempt(index: int) -> int | None:
                async with workers[index % 2]() as db:
                    await barrier.wait()
                    return await reserve_login_attempt(db, f"global-{name}-{index}")

            results = await asyncio.gather(*(attempt(i) for i in range(140)))
            assert results.count(None) == 120
            assert all(1 <= result <= 60 for result in results if result is not None)
            async with workers[0]() as db:
                assert (await db.get(AuthLoginLimit, "global")).attempts == 120
                count = await db.scalar(
                    select(func.count()).select_from(AuthLoginLimit)
                )
                assert count == 121
                await db.execute(
                    text(
                        "UPDATE vui_auth_login_limits SET expires_at = clock_timestamp() "
                        "- interval '1 second' WHERE bucket_key = 'global'"
                    )
                )
                await db.commit()
            async with workers[1]() as db:
                assert await reserve_login_attempt(db, f"global-{name}-next") is None

    asyncio.run(run())


def test_missing_global_row_does_not_allow_a_password_check(postgres_url: str) -> None:
    """A broken limiter fails closed rather than returning an allowance."""

    async def run() -> None:
        async with _workers(postgres_url) as workers, workers[0]() as db:
            await db.execute(
                delete(AuthLoginLimit).where(AuthLoginLimit.bucket_key == "global")
            )
            await db.commit()
            try:
                with pytest.raises(NoResultFound):
                    await reserve_login_attempt(db, "synthetic")
            finally:
                await db.rollback()
                await db.execute(
                    insert(AuthLoginLimit).values(
                        bucket_key="global",
                        attempts=0,
                        expires_at=func.clock_timestamp(),
                    )
                )
                await db.commit()

    asyncio.run(run())


def test_retry_uses_both_windows_and_expired_rows_are_removed_in_batches(
    postgres_url: str,
) -> None:
    """Return the later expiry and bound the amount of cleanup per request."""

    async def run() -> None:
        async with _workers(postgres_url) as workers:
            login = f"retry-{uuid4().hex}"
            async with workers[0]() as db:
                for _ in range(10):
                    assert await reserve_login_attempt(db, login) is None
                await db.execute(
                    text(
                        "UPDATE vui_auth_login_limits SET attempts = 120, expires_at = "
                        "clock_timestamp() + interval '10 seconds' WHERE bucket_key = 'global'"
                    )
                )
                await db.execute(
                    text(
                        "UPDATE vui_auth_login_limits SET expires_at = "
                        "clock_timestamp() + interval '30 seconds' WHERE bucket_key = :key"
                    ),
                    {"key": _login_bucket_key(login)},
                )
                await db.commit()
                retry = await reserve_login_attempt(db, login)
                assert retry is not None and 10 < retry <= 30
                await db.execute(
                    text(
                        "UPDATE vui_auth_login_limits SET expires_at = "
                        "clock_timestamp() - interval '1 second'"
                    )
                )
                await db.execute(
                    text(
                        "INSERT INTO vui_auth_login_limits (bucket_key, attempts, expires_at) "
                        "SELECT 'login:' || lpad(to_hex(n), 64, '0'), 1, "
                        "clock_timestamp() - interval '1 second' FROM generate_series(1, 40) n"
                    )
                )
                await db.commit()
                assert await reserve_login_attempt(db, login) is None
                expired = await db.scalar(
                    select(func.count())
                    .select_from(AuthLoginLimit)
                    .where(AuthLoginLimit.expires_at <= func.clock_timestamp())
                )
                # One expired login window plus 40 seeded windows; 16 removed.
                assert expired == 25
                assert await reserve_login_attempt(db, login) is None
                assert await reserve_login_attempt(db, login) is None
                expired = await db.scalar(
                    select(func.count())
                    .select_from(AuthLoginLimit)
                    .where(AuthLoginLimit.expires_at <= func.clock_timestamp())
                )
                assert expired == 0

    asyncio.run(run())
