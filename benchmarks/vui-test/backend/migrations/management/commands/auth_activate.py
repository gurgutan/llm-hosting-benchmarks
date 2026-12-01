"""Prepare local access and import the existing catalogue atomically."""

import os
from typing import cast
from uuid import UUID

from django.conf import settings
from django.core.management.base import CommandError
from lamb.db.log import sql_logging_disable
from lamb.management.base import LambCommand
from sqlalchemy import func, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from migrations.management.commands.auth_bootstrap import (
    BOOTSTRAP_LOCK_ID,
    add_initial_administrator_arguments,
    create_initial_administrator,
)
from modules.auth.models import (
    AuthGroup,
    AuthGroupRole,
    AuthMembership,
    AuthUser,
    AuthUserRole,
)
from modules.auth.policy import ADMIN_ROLE_ID
from modules.auth.sessions import identity_key
from modules.search.source_config import (
    SourceConfigurationError,
    seed_runtime,
    validate_source_encryption_key,
)
from modules.search.source_models import SearchSettings
from vui.settings import environment_sources


def _active_administrator(db: Session, login: str) -> UUID | None:
    direct = select(AuthUserRole.user_id).where(AuthUserRole.role_id == ADMIN_ROLE_ID)
    grouped = (
        select(AuthMembership.user_id)
        .join(AuthGroupRole, AuthGroupRole.group_id == AuthMembership.group_id)
        .join(AuthGroup, AuthGroup.id == AuthMembership.group_id)
        .where(AuthGroupRole.role_id == ADMIN_ROLE_ID, AuthGroup.provider == "local")
    )
    return db.scalar(
        select(AuthUser.id).where(
            AuthUser.login_key == identity_key(login),
            AuthUser.provider == "local",
            AuthUser.is_active,
            AuthUser.id.in_(direct.union(grouped)),
        )
    )


class Command(LambCommand):
    """Create or reuse the initial administrator and activate local access."""

    help = "Prepare the initial administrator, import sources, and transfer existing workspaces."

    def add_arguments(self, parser) -> None:
        super().add_arguments(parser)
        add_initial_administrator_arguments(parser)
        parser.add_argument(
            "--startup",
            action="store_true",
            help="Activate enabled local access using VUI_AUTH_ADMIN_PASSWORD.",
        )

    def handle(self, *args, **options) -> None:
        if self.db_async:
            raise CommandError("Activation requires a synchronous database session.")
        startup = options["startup"]
        if startup and options["password_stdin"]:
            raise CommandError("Use either --startup or --password-stdin.")
        if startup and not settings.VUI_AUTH_ENABLED:
            return
        sql_logging_disable()
        db = cast(Session, self.db_session)
        try:
            with db.begin():
                db.execute(select(func.pg_advisory_xact_lock(BOOTSTRAP_LOCK_ID)))
                active = db.scalar(
                    select(SearchSettings.activated).where(SearchSettings.id == 1)
                )
                if active is None:
                    raise CommandError("Apply the VUI migrations before activation.")
                if active:
                    self.stdout.write("Local access has already been initialized.")
                    return
                password = (
                    os.environ.get("VUI_AUTH_ADMIN_PASSWORD") if startup else None
                )
                if startup and not password:
                    raise CommandError(
                        "Set VUI_AUTH_ADMIN_PASSWORD in deploy/.env.secrets "
                        "or activate local access manually."
                    )
                sources = environment_sources()
                owner = _active_administrator(db, options["login"])
                if owner is None:
                    if db.scalar(select(AuthUser.id).limit(1)) is not None:
                        raise CommandError(
                            "Use an existing active local Administrator as the owner."
                        )
                    validate_source_encryption_key()
                    owner = create_initial_administrator(
                        db,
                        options["login"],
                        options["display_name"],
                        password_stdin=options["password_stdin"],
                        configured_password=password,
                    )
                seed_runtime(db, sources, owner)
        except SourceConfigurationError as error:
            raise CommandError(str(error)) from None
        except OSError, SQLAlchemyError, ValueError:
            raise CommandError(
                "Could not initialize local access; check the migrations, encryption key and source configuration."
            ) from None
        self.stdout.write(self.style.SUCCESS("Local access initialized."))
