"""Verify the stdout JSON logging contract."""

import json
import logging
import re
from pathlib import Path

from lamb.log.constants import LAMB_LOG_FORMAT_SIMPLE
from lamb.log.formatters import RequestJsonFormatter

from vui import settings


def test_lamb_json_formatter_serializes_runtime_message() -> None:
    formatter = RequestJsonFormatter(LAMB_LOG_FORMAT_SIMPLE)
    record = logging.LogRecord(
        name="uvicorn.error",
        level=logging.INFO,
        pathname=__file__,
        lineno=12,
        msg="Application startup complete.",
        args=(),
        exc_info=None,
    )

    payload = json.loads(formatter.format(record))

    assert payload["level"] == "INFO"
    assert payload["msg"] == "Application startup complete."
    assert "ts" in payload


def test_lamb_json_formatter_preserves_structured_extra() -> None:
    formatter = RequestJsonFormatter(LAMB_LOG_FORMAT_SIMPLE)
    record = logging.LogRecord(
        name="modules.search",
        level=logging.INFO,
        pathname=__file__,
        lineno=24,
        msg="search_completed",
        args=(),
        exc_info=None,
    )

    record.request_id = "request-1"
    payload = json.loads(formatter.format(record))
    assert payload["msg"] == "search_completed"
    assert payload["extra"] == {"request_id": "request-1"}


def test_runtime_configs_use_lamb_json_without_file_sinks() -> None:
    repository = Path(__file__).parents[2]
    backend_config = settings.LOGGING
    nginx_configs = [
        (repository / "frontend/nginx.conf").read_text(),
        (repository / "deploy/nginx.conf").read_text(),
    ]
    frontend_dockerfile = (repository / "frontend/Dockerfile").read_text()

    assert backend_config["formatters"]["generic"]["class"] == (
        "lamb.log.formatters.RequestJsonFormatter"
    )
    assert "stream" not in backend_config["handlers"]["console"]
    assert "FileHandler" not in json.dumps(backend_config)
    for config in nginx_configs:
        assert "log_format graylog_json escape=json" in config
        assert "access_log /dev/stdout graylog_json" in config
        assert "error_log /dev/stdout warn;" in config
        assert "error_log /dev/stdout warn json" not in config
        assert "/var/log" not in config
        format_block = config.split("access_log", maxsplit=1)[0]
        json_template = "".join(re.findall(r"'([^']*)'", format_block))
        rendered = re.sub(r"\$[a-z_]+", "1", json_template)
        assert json.loads(rendered)["logger"] == "nginx.access"
    assert "FROM nginx:1.29-alpine" in frontend_dockerfile
    assert "ENV NGINX_ENTRYPOINT_QUIET_LOGS=1" in frontend_dockerfile
