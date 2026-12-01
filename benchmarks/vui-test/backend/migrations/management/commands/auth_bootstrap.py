"""Create the first local administrator without exposing its password."""

import getpass
import sys
import warnings
from argparse import ArgumentParser
from typing import cast
from uuid import UUID, uuid4

from django.contrib.auth.hashers import make_password
from django.core.management.base import CommandError
from lamb.db.log import sql_logging_disable
from lamb.management.base import LambCommand
from sqlalchemy import func, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from modules.auth.models import AuthUser, AuthUserRole
from modules.auth.policy import ADMIN_ROLE_ID
from modules.auth.sessions import identity_key

BOOTSTRAP_LOCK_ID = 0x5655490000000001


def add_initial_administrator_arguments(parser: ArgumentParser) -> None:
    """Accept an explicit login and optional secure password input."""
    parser.add_argument("--login", required=True, help="Local administrator login.")
    parser.add_argument("--display-name", help="Display name for a new administrator.")
    parser.add_argument(
        "--password-stdin",
        action="store_true",
        help="Read one password line from standard input when creating an administrator.",
    )


def _read_password(from_stdin: bool, *, configured: str | None = None) -> str:
    password = configured
    if password is None:
        try:
            if from_stdin:
                password = sys.stdin.readline(258)
                if password.endswith("\n"):
                    password = password[:-1]
                    password = password.removesuffix("\r")
            else:
                with warnings.catch_warnings():
                    warnings.simplefilter("error", getpass.GetPassWarning)
                    password = getpass.getpass("Administrator password: ")
        except EOFError, OSError, UnicodeError, getpass.GetPassWarning:
            raise CommandError(
                "Could not read the password securely. Use --password-stdin for automation."
            ) from None

    if not 12 <= len(password) <= 256:
        raise CommandError("The password must contain 12–256 characters.")
    try:
        password.encode("utf-8")
    except UnicodeError:
        raise CommandError("The password must contain valid Unicode text.") from None
    return password


def create_initial_administrator(
    db: Session,
    login: str,
    display_name: str | None,
    *,
    password_stdin: bool,
    configured_password: str | None = None,
) -> UUID:
    """Add the first administrator inside the caller's locked transaction."""
    login = login.strip()
    display_name = login if display_name is None else display_name.strip()
    if not 1 <= len(login) <= 128 or not 1 <= len(display_name) <= 128:
        raise CommandError("Login and display name must contain 1–128 characters.")
    try:
        login.encode("utf-8")
        display_name.encode("utf-8")
    except UnicodeError:
        raise CommandError(
            "Login and display name must be valid Unicode text."
        ) from None
    if "\x00" in login or "\x00" in display_name:
        raise CommandError("Login and display name cannot contain NUL characters.")
    key = identity_key(login)
    if not 1 <= len(key) <= 256:
        raise CommandError("The normalized login must contain 1–256 characters.")

    user_id = uuid4()
    db.add(
        AuthUser(
            id=user_id,
            login=login,
            login_key=key,
            display_name=display_name,
            provider="local",
            password_hash=make_password(
                _read_password(password_stdin, configured=configured_password)
            ),
        )
    )
    db.flush()
    db.add(AuthUserRole(user_id=user_id, role_id=ADMIN_ROLE_ID))
    return user_id


class Command(LambCommand):
    """Create an initial local administrator in an empty user catalog."""

    help = "Create the first local administrator without replacing existing users."

    def add_arguments(self, parser) -> None:
        super().add_arguments(parser)
        add_initial_administrator_arguments(parser)

    def handle(self, *args, **options) -> None:
        if self.db_async:
            raise CommandError("Bootstrap requires a synchronous database session.")
        sql_logging_disable()

        try:
            db = cast(Session, self.db_session)
            with db.begin():
                db.execute(select(func.pg_advisory_xact_lock(BOOTSTRAP_LOCK_ID)))
                if db.scalar(select(AuthUser.id).limit(1)) is not None:
                    raise CommandError(
                        "Bootstrap requires an empty user catalog; no changes were made."
                    )
                create_initial_administrator(
                    db,
                    options["login"],
                    options["display_name"],
                    password_stdin=options["password_stdin"],
                )
        except SQLAlchemyError:
            raise CommandError(
                "Could not create the administrator; check the database and migrations."
            ) from None

        self.stdout.write(self.style.SUCCESS("Initial local administrator created."))
