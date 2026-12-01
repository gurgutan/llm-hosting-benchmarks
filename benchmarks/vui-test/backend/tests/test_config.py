"""Security-focused settings tests."""

import asyncio
import subprocess
import sys
from pathlib import Path
from typing import cast
from unittest.mock import Mock

import httpx
import pytest
from django.conf import settings as django_settings

from modules.core.lifespan_manager import (
    _create_search,
    _managed_registry,
    _source_client,
    lifespan_manager,
)
from modules.search.source_config import RuntimeConfig, environment_limits
from modules.search.victorialogs.client import VictoriaLogsClient
from vui.settings import (
    SourceConfig,
    _configured_nonnegative_int,
    _configured_positive_finite,
    _configured_positive_int,
    _optional_credential,
    _optional_positive_limit,
    parse_sources,
)


@pytest.mark.parametrize("value", ["0", "-1", "unlimited", "none"])
def test_optional_upstream_limit_rejects_invalid_values(value: str) -> None:
    """Accept only positive integers or the explicit None marker."""
    with pytest.raises(ValueError, match="positive integer, empty, or None"):
        _optional_positive_limit(value)


def test_optional_upstream_limit_accepts_none_and_positive_values() -> None:
    """Expose a typed unbounded marker without weakening numeric validation."""
    assert _optional_positive_limit("") is None
    assert _optional_positive_limit("None") is None
    assert _optional_positive_limit(16) == 16
    assert _optional_positive_limit("16") == 16


def test_source_config_keeps_credentials_secret() -> None:
    """Mask source credentials in diagnostic representations."""
    source = parse_sources(
        '[{"id":"primary","name":"Primary",'
        '"base_url":"https://victorialogs.test",'
        '"login":"operator","password":"private-password"}]'
    )[0]

    assert "operator" not in repr(source)
    assert "private-password" not in repr(source)


@pytest.mark.parametrize(
    ("value", "expected"),
    [(None, True), ("true", True), ("false", False), ("", None), ("invalid", None)],
)
def test_httpx_verification_setting_from_environment(
    monkeypatch: pytest.MonkeyPatch, value: str | None, expected: bool | None
) -> None:
    """Use secure defaults and reject invalid TLS policy at startup."""
    if value is None:
        monkeypatch.delenv("VUI_HTTPX_VERIFY", raising=False)
    else:
        monkeypatch.setenv("VUI_HTTPX_VERIFY", value)
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            "from vui.settings import VUI_HTTPX_VERIFY; print(VUI_HTTPX_VERIFY)",
        ],
        cwd=Path(__file__).resolve().parents[1],
        capture_output=True,
        text=True,
        check=False,
        timeout=15,
    )
    if expected is None:
        assert result.returncode != 0
        assert "InvalidParamValueError" in result.stderr
    else:
        assert result.returncode == 0, result.stderr
        assert result.stdout.strip() == str(expected)


@pytest.mark.parametrize("auth_enabled", [False, True])
@pytest.mark.parametrize("verify", [False, True])
def test_backend_httpx_verification_applies_to_all_sources(
    monkeypatch: pytest.MonkeyPatch, verify: bool, auth_enabled: bool
) -> None:
    """Apply the TLS policy and mode-specific timeout to all source clients."""
    sources = parse_sources(
        '[{"id":"one","name":"First","base_url":"https://first.test","auth_kind":"none"},'
        '{"id":"two","name":"Second","base_url":"https://second.test","auth_kind":"none"}]'
    )
    factory = Mock(wraps=httpx.AsyncClient)
    monkeypatch.setattr(httpx, "AsyncClient", factory)
    monkeypatch.setattr(django_settings, "VUI_AUTH_ENABLED", auth_enabled)
    monkeypatch.setattr(django_settings, "VUI_SOURCES", sources)
    monkeypatch.setattr(django_settings, "VUI_HTTPX_VERIFY", verify)
    monkeypatch.setattr(django_settings, "VUI_TIMEOUT_SECONDS", 11)

    if auth_enabled:
        config = RuntimeConfig(
            revision=1,
            sources=sources,
            limits={**environment_limits(), "timeout_seconds": 23},
        )
        registry = _managed_registry(config)
    else:
        registry = lifespan_manager()

    async def create_clients() -> None:
        async with registry:
            pass

    asyncio.run(create_clients())

    timeout = 23 if auth_enabled else 11
    assert [
        (call.kwargs["verify"], call.kwargs["timeout"])
        for call in factory.call_args_list
    ] == [(verify, timeout)] * len(sources)


def test_empty_shared_credentials_are_absent() -> None:
    """Allow empty environment values for an unauthenticated source."""
    assert _optional_credential("") is None

    source = parse_sources(
        '[{"id":"primary","name":"Primary",'
        '"base_url":"https://victorialogs.test","auth_kind":"none"}]',
        _optional_credential(""),
        _optional_credential(""),
    )[0]

    async def check_auth() -> None:
        async with _source_client(source) as client:
            assert client.auth is None

    asyncio.run(check_auth())


def test_basic_source_still_requires_complete_credentials() -> None:
    """Reject Basic Auth when an empty shared value leaves the pair incomplete."""
    with pytest.raises(ValueError, match="Invalid VictoriaLogs"):
        parse_sources(
            '[{"id":"primary","name":"Primary",'
            '"base_url":"https://victorialogs.test","auth_kind":"basic"}]',
            "operator",
            _optional_credential(""),
        )


def test_settings_reject_credentials_in_source_url() -> None:
    """Keep Basic credentials in dedicated source fields only."""
    with pytest.raises(ValueError, match="Invalid VictoriaLogs"):
        parse_sources(
            '[{"id":"primary","name":"Primary",'
            '"base_url":"https://operator:secret@victorialogs.test",'
            '"login":"operator","password":"private-password"}]'
        )


def test_settings_apply_shared_source_credentials() -> None:
    """Use shared credentials when a basic source omits them."""
    source = parse_sources(
        '[{"id":"primary","name":"Primary","base_url":"https://victorialogs.test"}]',
        "operator",
        "private-password",
    )[0]

    assert source.login == "operator"
    assert source.password == "private-password"

    async def check_auth() -> None:
        async with _source_client(source) as client:
            request = httpx.Request(
                "GET", "https://victorialogs.test/select/logsql/query"
            )
            assert isinstance(client.auth, httpx.BasicAuth)
            authenticated = next(client.auth.auth_flow(request))
            assert authenticated.headers["Authorization"].startswith("Basic ")

    asyncio.run(check_auth())


def test_source_credentials_override_shared_credentials() -> None:
    """Keep explicit source credentials ahead of shared defaults."""
    source = parse_sources(
        '[{"id":"primary","name":"Primary",'
        '"base_url":"https://victorialogs.test",'
        '"login":"source-user","password":"source-password"}]',
        "shared-user",
        "shared-password",
    )[0]

    assert source.login == "source-user"
    assert source.password == "source-password"


def test_settings_reject_old_environment_shape() -> None:
    """Require the explicit source catalogue rather than legacy scalar values."""
    assert parse_sources(None) == ()


def test_settings_reject_duplicate_sources_without_exposing_input() -> None:
    """Reject duplicates while redacting source credentials."""
    raw = (
        '[{"id":"one","name":"First","base_url":"https://logs.test",'
        '"login":"private-login","password":"private-password"},'
        '{"id":"one","name":"First","base_url":"https://logs.test",'
        '"login":"private-login","password":"private-password"}]'
    )
    with pytest.raises(ValueError) as error:
        parse_sources(raw)
    assert "private-login" not in str(error.value)
    assert "private-password" not in str(error.value)


@pytest.mark.parametrize("value", ["", "None", "garbage", "nan", "inf", "0", "-1"])
def test_query_range_setting_rejects_invalid_values(
    monkeypatch: pytest.MonkeyPatch, value: str
) -> None:
    """Reject empty, non-numeric, non-finite and non-positive range settings."""
    monkeypatch.setenv("VUI_MAX_QUERY_RANGE_SECONDS", value)
    with pytest.raises(ValueError, match="positive"):
        _configured_positive_int("VUI_MAX_QUERY_RANGE_SECONDS", 345600)


@pytest.mark.parametrize("value", ["", "None", "garbage", "nan", "inf", "0", "-1"])
@pytest.mark.parametrize(
    "setting", ["VUI_SEARCH_DEADLINE_SECONDS", "VUI_COUNT_DEADLINE_SECONDS"]
)
def test_deadline_settings_reject_invalid_values(
    monkeypatch: pytest.MonkeyPatch, value: str, setting: str
) -> None:
    """Reject empty, non-numeric, non-finite and non-positive deadlines."""
    monkeypatch.setenv(setting, value)
    with pytest.raises(ValueError, match="positive"):
        _configured_positive_finite(setting, 10.0)


def test_lifecycle_propagates_query_limits(monkeypatch: pytest.MonkeyPatch) -> None:
    """Wire configured range and deadlines into each source Search service."""
    monkeypatch.setattr(django_settings, "VUI_MAX_QUERY_RANGE_SECONDS", 1234)
    monkeypatch.setattr(django_settings, "VUI_MAX_PAGE_OFFSET", 200)
    monkeypatch.setattr(django_settings, "VUI_MAX_AGGREGATION_BUCKETS", 12)
    monkeypatch.setattr(django_settings, "VUI_AGGREGATE_MAX_SERIES", 50)
    monkeypatch.setattr(django_settings, "VUI_AGGREGATE_MAX_GROUPS", 1000)
    monkeypatch.setattr(django_settings, "VUI_HEAVY_AGGREGATE_MAX_RANGE_SECONDS", 900)
    monkeypatch.setattr(django_settings, "VUI_HEAVY_AGGREGATE_MAX_CONCURRENT", 2)
    monkeypatch.setattr(django_settings, "VUI_HEAVY_AGGREGATE_MAX_QUEUED", 3)
    monkeypatch.setattr(django_settings, "VUI_SEARCH_DEADLINE_SECONDS", 4.5)
    monkeypatch.setattr(django_settings, "VUI_COUNT_DEADLINE_SECONDS", 2.5)
    monkeypatch.setattr(django_settings, "VUI_AGGREGATE_DEADLINE_SECONDS", 3.5)
    source = SourceConfig(
        id="test",
        name="Test",
        base_url="http://logs.test",
        auth_kind="none",
        login=None,
        password=None,
        account_id=None,
        project_id=None,
    )

    async def run() -> None:
        client = httpx.AsyncClient(base_url=source.base_url)
        search = _create_search(client, source)
        try:
            assert search.query_limits == {
                "max_range_seconds": 1234,
                "max_page_offset": 200,
                "max_aggregation_buckets": 12,
                "aggregate_max_series": 50,
                "aggregate_max_groups": 1000,
                "heavy_aggregate_max_range_seconds": 900,
                "heavy_aggregate_max_concurrent": 2,
                "heavy_aggregate_max_queued": 3,
                "search_deadline_seconds": 4.5,
                "count_deadline_seconds": 2.5,
                "aggregate_deadline_seconds": 3.5,
            }
            adapter = cast(VictoriaLogsClient, search._client)
            assert adapter._max_query_range_seconds == 1234
        finally:
            await client.aclose()

    asyncio.run(run())


@pytest.mark.parametrize("value", ["", "None", "garbage", "nan", "inf", "-1", "1.5"])
def test_page_offset_setting_rejects_invalid_values(
    monkeypatch: pytest.MonkeyPatch, value: str
) -> None:
    """Reject invalid or unlimited values for the finite pagination policy."""
    monkeypatch.setenv("VUI_MAX_PAGE_OFFSET", value)
    with pytest.raises(ValueError, match="non-negative integer"):
        _configured_nonnegative_int("VUI_MAX_PAGE_OFFSET", 9900)


def test_page_offset_setting_defaults_and_zero(monkeypatch: pytest.MonkeyPatch) -> None:
    """Use a finite default and allow disabling navigation beyond page one."""
    monkeypatch.delenv("VUI_MAX_PAGE_OFFSET", raising=False)
    assert _configured_nonnegative_int("VUI_MAX_PAGE_OFFSET", 9900) == 9900
    monkeypatch.setenv("VUI_MAX_PAGE_OFFSET", "0")
    assert _configured_nonnegative_int("VUI_MAX_PAGE_OFFSET", 9900) == 0
