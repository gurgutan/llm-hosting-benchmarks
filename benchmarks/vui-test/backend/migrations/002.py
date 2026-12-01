"""
meta: create authentication and role assignment tables
"""

from sqlalchemy.orm import Session

from migrations.utils import postgres_execute


def apply(db_session: Session) -> None:
    """Execute the numbered SQL migration."""
    postgres_execute(db_session, "sql/002.sql")
