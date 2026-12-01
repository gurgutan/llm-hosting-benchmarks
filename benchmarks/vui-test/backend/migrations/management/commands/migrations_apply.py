"""Check or apply pending VUI migrations."""

from typing import cast

from django.core.management.base import CommandError
from lamb.management.base import LambCommand
from sqlalchemy.orm import Session

from migrations.utils import MigrationError, migrations_apply, migrations_pending
from migrations.workspace_catalogue import WorkspaceMigrationError


class Command(LambCommand):
    """Apply numbered migrations to the configured database."""

    help = "Check or apply every pending numbered VUI migration."

    def add_arguments(self, parser) -> None:
        super().add_arguments(parser)
        mode = parser.add_mutually_exclusive_group()
        mode.add_argument(
            "--check-only",
            action="store_true",
            help="Check database connectivity and the workspace catalogue without writing.",
        )
        mode.add_argument(
            "--rename-conflicting-workspaces",
            action="store_true",
            help="Apply migrations and append numeric suffixes to conflicting workspace names.",
        )

    def handle(self, *args, **options) -> None:
        if self.db_async:
            raise CommandError("Migrations require a synchronous database session.")
        db_session = cast(Session, self.db_session)
        try:
            if options["check_only"]:
                pending = migrations_pending(db_session, check_workspace_catalogue=True)
                identifiers = ", ".join(map(str, pending)) or "none"
                self.stdout.write(
                    f"Migration preflight passed. Pending migrations: {identifiers}."
                )
                return
            renamed = migrations_apply(
                db_session,
                rename_conflicting_workspaces=options["rename_conflicting_workspaces"],
            )
        except (MigrationError, WorkspaceMigrationError) as error:
            raise CommandError(str(error)) from None
        if renamed:
            self.stdout.write(
                f"Renamed {renamed} workspace(s) with conflicting titles."
            )
