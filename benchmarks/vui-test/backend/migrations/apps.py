"""Migration Django application configuration."""

from django.apps import AppConfig


class MigrationsConfig(AppConfig):
    """Register VUI migration management commands."""

    name = "migrations"
