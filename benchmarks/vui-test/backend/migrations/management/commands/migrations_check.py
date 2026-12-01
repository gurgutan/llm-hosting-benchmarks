"""Fail when VUI has unapplied migrations."""

from typing import cast

from django.core.management.base import CommandError
from lamb.management.base import LambCommand
from sqlalchemy.orm import Session

from migrations.utils import MigrationError, migrations_pending


class Command(LambCommand):
    """Check that every discovered migration is applied."""

    help = "Fail when the configured database has pending VUI migrations."

    def handle(self, *args, **options) -> None:
        if self.db_async:
            raise CommandError("Migrations require a synchronous database session.")
        try:
            pending = migrations_pending(cast(Session, self.db_session))
        except MigrationError as error:
            raise CommandError(str(error)) from None
        if pending:
            identifiers = ", ".join(map(str, pending))
            raise CommandError(f"Pending migrations: {identifiers}")
