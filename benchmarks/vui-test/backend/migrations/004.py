"""
meta: add workspace ownership and object access grants
"""

from sqlalchemy.orm import Session

from migrations.utils import postgres_execute


def apply(db_session: Session) -> None:
    """Execute the numbered SQL migration."""
    postgres_execute(db_session, "sql/004.sql")
