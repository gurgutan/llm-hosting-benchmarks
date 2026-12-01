"""Shared runtime helpers."""

from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from modules.core.models import SavedWorkspace


async def database_ready(db_session: AsyncSession) -> bool:
    """Check connectivity and the required migrated workspace table."""
    try:
        await db_session.execute(select(SavedWorkspace.id).limit(1))
    except OSError, SQLAlchemyError:
        return False
    return True
