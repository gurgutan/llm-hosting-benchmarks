"""Core Django application configuration."""

import logging

from django.apps import AppConfig
from django_asgi_lifespan.register import register_lifespan_manager
from lamb.db.log import sql_logging_enable

from modules.core.lifespan_manager import lifespan_manager

logger = logging.getLogger(__name__)


class CoreConfig(AppConfig):
    """Register shared lifecycle and logging integrations."""

    name = "modules.core"

    def ready(self) -> None:
        """Initialize process-wide infrastructure hooks."""
        register_lifespan_manager(context_manager=lifespan_manager)
        sql_logging_enable()
        logger.debug("VUI core initialized")
