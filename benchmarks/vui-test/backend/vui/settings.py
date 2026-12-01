"""Django, Lamb, database, source, and logging configuration."""

from __future__ import annotations

import json
import logging.config
import math
import os
import re
import sys
from dataclasses import dataclass
from functools import partial
from pathlib import Path
from typing import Any

import httpx
from lamb.log.constants import LAMB_LOG_FORMAT_PREFIXNO, LAMB_LOG_FORMAT_SIMPLE
from lamb.log.utils import inject_logging_factory
from lamb.utils import dpath_value
from lamb.utils.transformers import tf_list_int, tf_list_string, transform_boolean
from lamb.utils.validators import validate_not_empty

BASE_DIR = Path(__file__).resolve().parent.parent


@dataclass(frozen=True, slots=True, repr=False)
class SourceConfig:
    """Describe one server-owned VictoriaLogs connection."""

    id: str
    name: str
    base_url: str
    auth_kind: str
    login: str | None
    password: str | None
    account_id: str | None
    project_id: str | None

    def __repr__(self) -> str:
        """Keep credentials out of diagnostic representations."""
        return (
            f"SourceConfig(id={self.id!r}, name={self.name!r}, "
            f"base_url={self.base_url!r}, auth_kind={self.auth_kind!r})"
        )


def _optional_string(value: object) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str) or not value.strip():
        raise ValueError("invalid optional string")
    return value.strip()


def _optional_credential(value: str) -> str | None:
    """Treat an explicitly empty shared credential as absent."""
    return value or None


def _optional_positive_limit(value: str | int) -> int | None:
    """Parse a positive limit or the explicit unbounded marker."""
    if isinstance(value, str) and value in {"", "None"}:
        return None
    try:
        return _positive(int(value))
    except (TypeError, ValueError) as error:
        raise ValueError("limit must be a positive integer, empty, or None") from error


def _source_url(value: object) -> str:
    if not isinstance(value, str):
        raise TypeError("invalid source URL")
    url = httpx.URL(value)
    if (
        url.scheme not in {"http", "https"}
        or not url.host
        or url.userinfo
        or url.query
        or url.fragment
    ):
        raise ValueError("invalid source URL")
    return str(url).rstrip("/")


def _source_string(item: dict[str, object], key: str, maximum: int) -> str:
    value = item.get(key)
    if not isinstance(value, str) or not value.strip() or len(value) > maximum:
        raise ValueError(f"invalid source {key}")
    return value.strip()


def parse_sources(
    value: str | None,
    shared_login: str | None = None,
    shared_password: str | None = None,
) -> tuple[SourceConfig, ...]:
    """Parse the public source catalogue without retaining its raw JSON."""
    if value is None:
        return ()
    try:
        raw = json.loads(value)
        if not isinstance(raw, list) or not 1 <= len(raw) <= 100:
            raise ValueError("invalid source catalogue")
        result: list[SourceConfig] = []
        allowed = {
            "id",
            "name",
            "base_url",
            "auth_kind",
            "login",
            "password",
            "account_id",
            "project_id",
        }
        for candidate in raw:
            if not isinstance(candidate, dict) or set(candidate) - allowed:
                raise ValueError("invalid source entry")
            item: dict[str, object] = candidate
            source_id = _source_string(item, "id", 64)
            if re.fullmatch(r"[A-Za-z0-9_-]+", source_id) is None:
                raise ValueError("invalid source id")
            auth_kind = item.get("auth_kind", "basic")
            if not isinstance(auth_kind, str) or auth_kind not in {"basic", "none"}:
                raise ValueError("invalid source auth kind")
            login = _optional_string(item.get("login")) or shared_login
            password = _optional_string(item.get("password")) or shared_password
            if auth_kind == "basic" and (login is None or password is None):
                raise ValueError("basic source credentials are missing")
            result.append(
                SourceConfig(
                    id=source_id,
                    name=_source_string(item, "name", 100),
                    base_url=_source_url(item.get("base_url")),
                    auth_kind=auth_kind,
                    login=login,
                    password=password,
                    account_id=_optional_string(item.get("account_id")),
                    project_id=_optional_string(item.get("project_id")),
                )
            )
        if len({source.id for source in result}) != len(result):
            raise ValueError("source identifiers must be unique")
        return tuple(result)
    except json.JSONDecodeError, TypeError, ValueError:
        raise ValueError("Invalid VictoriaLogs source configuration") from None


def _positive(value: int) -> int:
    if value <= 0:
        raise ValueError("value must be positive")
    return value


def _positive_finite(value: float) -> float:
    """Require a positive finite duration setting."""
    if not math.isfinite(value) or value <= 0:
        raise ValueError("value must be positive and finite")
    return value


def _configured_positive_int(name: str, default: int) -> int:
    """Parse a required positive integer without treating bad input as absent."""
    raw = dpath_value(os.environ, name, default=default)
    try:
        value = int(raw)
    except (TypeError, ValueError) as error:
        raise ValueError(f"{name} must be a positive integer") from error
    return _positive(value)


def _configured_nonnegative_int(name: str, default: int) -> int:
    """Parse a required non-negative integer without unlimited markers."""
    raw = dpath_value(os.environ, name, default=default)
    try:
        value = int(raw)
    except (TypeError, ValueError) as error:
        raise ValueError(f"{name} must be a non-negative integer") from error
    if value < 0:
        raise ValueError(f"{name} must be a non-negative integer")
    return value


def _configured_positive_finite(name: str, default: float) -> float:
    """Parse a required positive finite float without silent fallbacks."""
    raw = dpath_value(os.environ, name, default=default)
    try:
        value = float(raw)
    except (TypeError, ValueError) as error:
        raise ValueError(f"{name} must be positive and finite") from error
    return _positive_finite(value)


def _connect_options(
    cfg: Any,
    sync: bool,
    pooled: bool,
    target_session_attrs: str | None = None,
) -> dict[str, str]:
    """Select a writable PostgreSQL node only for multi-host connections."""
    _ = sync, pooled
    if cfg.multi_host and target_session_attrs is not None:
        return {"target_session_attrs": target_session_attrs}
    return {}


# Application and deployment.
SECRET_KEY = "vui-runtime-only-not-for-signing"
DEBUG = dpath_value(
    os.environ, "VUI_DEBUG", str, transform=transform_boolean, default=False
)
ALLOWED_HOSTS = dpath_value(
    os.environ, "VUI_ALLOWED_HOSTS", str, transform=tf_list_string, default=["*"]
)
VUI_AUTH_ENABLED = dpath_value(
    os.environ, "VUI_AUTH_ENABLED", str, transform=transform_boolean, default=False
)
VUI_AUTH_COOKIE_SECURE = dpath_value(
    os.environ, "VUI_AUTH_COOKIE_SECURE", str, transform=transform_boolean, default=True
)
VUI_AUTH_ORIGIN = dpath_value(os.environ, "VUI_AUTH_ORIGIN", str, default=None) or None
VUI_AUTH_SECRET_KEY = (
    dpath_value(os.environ, "VUI_AUTH_SECRET_KEY", str, default=None) or None
)
ROOT_URLCONF = "vui.urls"
WSGI_APPLICATION = "vui.wsgi.application"
ASGI_APPLICATION = "vui.asgi.application"
USE_TZ = True
DEFAULT_CHARSET = "utf-8"
DATA_UPLOAD_MAX_MEMORY_SIZE = 1024 * 1024

# VictoriaLogs connections and limits.
VUI_HTTPX_VERIFY = transform_boolean(
    dpath_value(os.environ, "VUI_HTTPX_VERIFY", str, default=True)
)
VUI_VICTORIA_LOGIN = dpath_value(
    os.environ, "VUI_VICTORIA_LOGIN", str, transform=_optional_credential, default=None
)
VUI_VICTORIA_PASSWORD = dpath_value(
    os.environ,
    "VUI_VICTORIA_PASSWORD",
    str,
    transform=_optional_credential,
    default=None,
)


def environment_sources() -> tuple[SourceConfig, ...]:
    """Read the legacy catalogue for runtime or a one-time activation."""
    return parse_sources(
        dpath_value(os.environ, "VUI_SOURCES", str, default=None) or None,
        VUI_VICTORIA_LOGIN,
        VUI_VICTORIA_PASSWORD,
    )


VUI_SOURCES = () if VUI_AUTH_ENABLED else environment_sources()
VUI_TIMEOUT_SECONDS = dpath_value(
    os.environ, "VUI_TIMEOUT_SECONDS", int, transform=_positive, default=8
)
VUI_MAX_QUERY_RANGE_SECONDS = _configured_positive_int(
    "VUI_MAX_QUERY_RANGE_SECONDS", 345600
)
VUI_MAX_PAGE_OFFSET = _configured_nonnegative_int("VUI_MAX_PAGE_OFFSET", 9900)
VUI_SEARCH_DEADLINE_SECONDS = _configured_positive_finite(
    "VUI_SEARCH_DEADLINE_SECONDS", 10.0
)
VUI_COUNT_DEADLINE_SECONDS = _configured_positive_finite(
    "VUI_COUNT_DEADLINE_SECONDS", 6.0
)
VUI_AGGREGATE_DEADLINE_SECONDS = _configured_positive_finite(
    "VUI_AGGREGATE_DEADLINE_SECONDS", 8.0
)
VUI_MAX_AGGREGATION_BUCKETS = _configured_positive_int(
    "VUI_MAX_AGGREGATION_BUCKETS", 1000
)
VUI_MAX_RESPONSE_BYTES = dpath_value(
    os.environ,
    "VUI_MAX_RESPONSE_BYTES",
    int,
    transform=_positive,
    default=8 * 1024 * 1024,
)
VUI_MAX_CONCURRENT = _optional_positive_limit(
    dpath_value(os.environ, "VUI_MAX_CONCURRENT", default=4)
)
VUI_MAX_QUEUED = _optional_positive_limit(
    dpath_value(os.environ, "VUI_MAX_QUEUED", default=8)
)
if (VUI_MAX_CONCURRENT is None) != (VUI_MAX_QUEUED is None):
    raise ValueError(
        "VUI_MAX_CONCURRENT and VUI_MAX_QUEUED must both be None or positive integers"
    )
VUI_MAX_CONCURRENT_AGGREGATES = _optional_positive_limit(
    dpath_value(os.environ, "VUI_MAX_CONCURRENT_AGGREGATES", default=2)
)
VUI_AGGREGATE_MAX_SERIES = _configured_positive_int("VUI_AGGREGATE_MAX_SERIES", 100)
VUI_AGGREGATE_MAX_GROUPS = _configured_positive_int("VUI_AGGREGATE_MAX_GROUPS", 2000)
VUI_HEAVY_AGGREGATE_MAX_RANGE_SECONDS = _configured_positive_int(
    "VUI_HEAVY_AGGREGATE_MAX_RANGE_SECONDS", 3600
)
VUI_HEAVY_AGGREGATE_MAX_CONCURRENT = _configured_positive_int(
    "VUI_HEAVY_AGGREGATE_MAX_CONCURRENT", 1
)
VUI_HEAVY_AGGREGATE_MAX_QUEUED = _configured_positive_int(
    "VUI_HEAVY_AGGREGATE_MAX_QUEUED", 4
)

# Lamb database connection.
VUI_POSTGRES_HOST = dpath_value(
    os.environ, "VUI_POSTGRES_HOST", str, transform=tf_list_string
)
VUI_POSTGRES_PORT = dpath_value(
    os.environ, "VUI_POSTGRES_PORT", str, transform=tf_list_int
)
VUI_POSTGRES_NAME = dpath_value(os.environ, "VUI_POSTGRES_NAME", str)
VUI_POSTGRES_USER = dpath_value(os.environ, "VUI_POSTGRES_USER", str)
VUI_POSTGRES_PASS = dpath_value(os.environ, "VUI_POSTGRES_PASS", str, default="")

LAMB_APP_NAME = "vui"
LAMB_DEVICE_DEFAULT_LOCALE = "en_US"
LAMB_DEVICE_INFO_LOCALE_VALID_SEPS = ("_", "-")
LAMB_DB_CONFIG = {
    "default": {
        "driver": "postgresql+psycopg",
        "async_driver": "postgresql+asyncpg",
        "host": VUI_POSTGRES_HOST,
        "port": VUI_POSTGRES_PORT,
        "db_name": VUI_POSTGRES_NAME,
        "username": VUI_POSTGRES_USER,
        "password": VUI_POSTGRES_PASS,
        "connect_options": partial(_connect_options, target_session_attrs="read-write"),
        "aconnect_options": partial(
            _connect_options, target_session_attrs="read-write"
        ),
        "engine_options": {
            "pool_pre_ping": True,
            "pool_size": 5,
            "max_overflow": 5,
            "pool_timeout": 5,
            "hide_parameters": True,
            "connect_args": {
                "connect_timeout": 5,
                "options": "-c statement_timeout=5000",
            },
        },
        "aengine_options": {
            "pool_pre_ping": True,
            "pool_size": 50,
            "max_overflow": 5,
            "pool_timeout": 5,
            "hide_parameters": True,
            "connect_args": {
                "timeout": 5,
                "server_settings": {
                    "jit": "off",
                    "statement_timeout": "5000",
                    "application_name": "vui",
                },
            },
        },
    },
    "replica": {
        "driver": "postgresql+psycopg",
        "async_driver": "postgresql+asyncpg",
        "host": VUI_POSTGRES_HOST,
        "port": VUI_POSTGRES_PORT,
        "db_name": VUI_POSTGRES_NAME,
        "username": VUI_POSTGRES_USER,
        "password": VUI_POSTGRES_PASS,
        "connect_options": partial(
            _connect_options, target_session_attrs="prefer-standby"
        ),
        "aconnect_options": partial(
            _connect_options, target_session_attrs="prefer-standby"
        ),
        "engine_options": {
            "pool_pre_ping": True,
            "pool_size": 5,
            "max_overflow": 5,
            "pool_timeout": 5,
            "hide_parameters": True,
            "connect_args": {
                "connect_timeout": 5,
                "options": "-c statement_timeout=5000",
            },
        },
        "aengine_options": {
            "pool_pre_ping": True,
            "pool_size": 50,
            "max_overflow": 5,
            "pool_timeout": 5,
            "hide_parameters": True,
            "connect_args": {
                "timeout": 5,
                "server_settings": {
                    "jit": "off",
                    "statement_timeout": "5000",
                    "application_name": "vui",
                },
            },
        },
    },
}
LAMB_DB_CONTEXT_POOLED_METRICS = True
LAMB_DB_CONTEXT_POOLED_SETTINGS = True

# Lamb response and logging configuration.
LAMB_LOG_JSON_ENABLE = dpath_value(
    os.environ,
    "LAMB_LOG_JSON_ENABLE",
    str,
    transform=transform_boolean,
    default=True,
)
LAMB_LOG_JSON_HIDE = dpath_value(
    os.environ, "LAMB_LOG_JSON_HIDE", str, transform=tf_list_string, default=[]
)
LAMB_LOG_FORMAT_TIME_ZONE = "UTC"
LAMB_LOG_HEADER_XRAY = "HTTP_X_LAMB_XRAY"
LAMB_LOG_HEADER_XLINE = "HTTP_X_LAMB_XLINE"
LAMB_LOG_SQL_VERBOSE = not VUI_AUTH_ENABLED and dpath_value(
    os.environ,
    "LAMB_LOG_SQL_VERBOSE",
    str,
    transform=transform_boolean,
    default=False,
)
LAMB_LOG_SQL_VERBOSE_THRESHOLD = dpath_value(
    os.environ, "LAMB_LOG_SQL_VERBOSE_THRESHOLD", float, default=None
)
LAMB_RESPONSE_APPLY_TO_APPS = ["*"]
LAMB_RESPONSE_JSON_ENGINE = "orjson"
LAMB_RESPONSE_JSON_INDENT = None
LAMB_RESPONSE_DATE_FORMAT = "%Y-%m-%d"
LAMB_RESPONSE_ENCODER = "lamb.json.encoder.JsonEncoder"
LAMB_RESPONSE_DATETIME_TRANSFORMER = (
    "lamb.utils.transformers.transform_datetime_iso_auto_zulu"
)
LAMB_DPATH_DICT_ENGINE = "reduce"

INSTALLED_APPS = [
    "lamb.LambAppConfig",
    "modules.core.apps.CoreConfig",
    "modules.search.apps.SearchConfig",
    "modules.workspace.apps.WorkspaceConfig",
    "migrations.apps.MigrationsConfig",
]

MIDDLEWARE = [
    "modules.core.middleware.HttpMetricsMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django_asgi_lifespan.middleware.LifespanStateMiddleware",
    "lamb.middleware.db.LambSQLAlchemyMiddleware",
    "modules.auth.middleware.AuthBoundaryMiddleware",
    "modules.workspace.middleware.WorkspaceCacheMiddleware",
    "lamb.middleware.rest.LambRestApiJsonMiddleware",
]

LOG_LEVEL = dpath_value(
    os.environ, "VUI_LOG_LEVEL", str, transform=validate_not_empty, default="INFO"
)
_log_formatter = (
    "lamb.log.formatters.RequestJsonFormatter"
    if LAMB_LOG_JSON_ENABLE
    else "lamb.log.formatters.MultilineFormatter"
)
_log_format = (
    LAMB_LOG_FORMAT_SIMPLE if sys.platform == "darwin" else LAMB_LOG_FORMAT_PREFIXNO
)

LOGGING: dict[str, Any] = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {
        "generic": {"format": _log_format, "class": _log_formatter},
    },
    "handlers": {
        "console": {
            "class": "logging.StreamHandler",
            "formatter": "generic",
            "level": LOG_LEVEL,
        },
    },
    "loggers": {
        "django": {"handlers": ["console"], "level": "WARNING", "propagate": True},
        "lamb": {"handlers": ["console"], "level": LOG_LEVEL, "propagate": True},
        "py.warnings": {"handlers": ["console"], "level": "WARNING", "propagate": True},
        "modules": {"handlers": ["console"], "level": LOG_LEVEL, "propagate": True},
    },
}
inject_logging_factory()
logging.config.dictConfig(LOGGING)
