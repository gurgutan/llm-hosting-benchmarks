"""Source configuration and routing isolation contracts."""

import asyncio

import httpx
import pytest
from asgi_app import create_app
from django.conf import settings as django_settings
from test_api import ApiVictoriaLogs

from modules.core.lifespan_manager import lifespan_manager
from modules.core.types import JsonScalar
from modules.search.contracts import AggregateQuerySpec
from modules.search.registry import SearchRegistration, SearchRegistry
from modules.search.service import Search
from modules.search.streams import StreamSummary
from vui.settings import parse_sources


class SourceAdapter(ApiVictoriaLogs):
    """Provide aggregate support for source routing contracts."""

    async def query_streams(self, timeout_seconds: int) -> tuple[StreamSummary, ...]:
        return ()

    async def query_aggregate(
        self, spec: AggregateQuerySpec
    ) -> list[dict[str, JsonScalar]]:
        return [{"metric_0": 1}]


def test_source_catalog_rejects_duplicates_and_masks_invalid_input() -> None:
    """Reject ambiguous source ids without printing credentials."""
    source = {
        "id": "one",
        "name": "First",
        "base_url": "https://logs.test",
        "login": "private-login",
        "password": "private-password",
    }
    raw = __import__("json").dumps([source, source])
    with pytest.raises(ValueError) as error:
        parse_sources(raw)
    assert "private-password" not in str(error.value)
    assert "private-login" not in str(error.value)


def test_source_catalog_supports_anonymous_explicit_sources() -> None:
    """Support anonymous sources in the required explicit catalogue."""
    configured = parse_sources(
        '[{"id":"test","name":"Test","base_url":"http://logs.test","auth_kind":"none"}]'
    )
    assert configured[0].id == "test"


def test_all_search_operations_select_source_and_reject_missing() -> None:
    """Keep every operation inside its requested source boundary."""

    async def run() -> None:
        app = create_app(Search(SourceAdapter(), source_id="first"))
        app.state.search_registry = SearchRegistry(
            (
                SearchRegistration(
                    "first", "First", Search(SourceAdapter(), source_id="first")
                ),
                SearchRegistration(
                    "second", "Second", Search(SourceAdapter(), source_id="second")
                ),
            )
        )
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://test",
        ) as client:
            catalog = (await client.get("/api/v1/sources")).json()
            assert catalog == {
                "sources": [
                    {"id": "first", "name": "First"},
                    {"id": "second", "name": "Second"},
                ],
                "default_source_id": "first",
                "query_limits": {
                    "max_range_seconds": 345600,
                    "max_page_offset": 9900,
                    "max_aggregation_buckets": 1000,
                    "aggregate_max_series": 100,
                    "aggregate_max_groups": 2000,
                    "heavy_aggregate_max_range_seconds": 3600,
                    "heavy_aggregate_max_concurrent": 1,
                    "heavy_aggregate_max_queued": 4,
                    "search_deadline_seconds": 10,
                    "count_deadline_seconds": 6,
                    "aggregate_deadline_seconds": 8,
                },
            }
            for source_id in ("first", "second", "missing"):
                await _check_operations(client, source_id)

    asyncio.run(run())


async def _check_operations(client: httpx.AsyncClient, source_id: str) -> None:
    common = {
        "source_id": source_id,
        "query": "*",
        "time_range": {"type": "relative", "duration": "15m"},
    }
    operations = {
        "/search": common,
        "/search/page": common,
        "/search/hits": {
            **common,
            "time_range": {
                "type": "absolute",
                "start": "2026-09-07T09:45:00Z",
                "end": "2026-09-07T10:00:00Z",
            },
        },
        "/search/fields": common,
        "/search/field-values": {**common, "field": "level"},
        "/search/context": {
            "source_id": source_id,
            "query": "*",
            "event_time": "2026-09-07T10:00:00Z",
        },
        "/search/aggregate": {
            **common,
            "widgets": [
                {
                    "widget_id": "count",
                    "data": {"metrics": [{"id": "count", "aggregator": "count"}]},
                }
            ],
        },
    }
    for path, payload in operations.items():
        response = await client.post(f"/api/v1{path}", json=payload)
        assert response.status_code == (400 if source_id == "missing" else 200), (
            response.text
        )
        if source_id != "missing":
            assert response.json()["source_id"] == source_id
    response = await client.get("/api/v1/streams", params={"source_id": source_id})
    assert response.status_code == (400 if source_id == "missing" else 200)
    if source_id != "missing":
        assert response.json()["source_id"] == source_id


def test_environment_catalog_starts_isolated_clients(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Build and close one executor per configured connection at startup."""
    monkeypatch.setenv("VUI_POSTGRES_HOST", "localhost")
    monkeypatch.setenv("VUI_POSTGRES_NAME", "vui_test")
    monkeypatch.setenv("VUI_POSTGRES_USER", "vui_test")
    monkeypatch.setenv("VUI_POSTGRES_PASS", "synthetic-password")
    sources = parse_sources(
        '[{"id":"a","name":"A","base_url":"http://a.test","auth_kind":"none"},{"id":"b","name":"B","base_url":"http://b.test","auth_kind":"none"}]'
    )

    async def run() -> None:
        monkeypatch.setattr(django_settings, "VUI_POSTGRES_HOST", "localhost")
        monkeypatch.setattr(django_settings, "VUI_POSTGRES_NAME", "vui_test")
        monkeypatch.setattr(django_settings, "VUI_POSTGRES_USER", "vui_test")
        monkeypatch.setattr(django_settings, "VUI_POSTGRES_PASS", "synthetic-password")
        monkeypatch.setattr(django_settings, "VUI_SOURCES", sources)
        async with lifespan_manager() as state:
            registry = state["search_registry"]
            assert isinstance(registry, SearchRegistry)
            assert registry.catalogue() == (("a", "A"), ("b", "B"))
            assert registry.select("a") is not registry.select("b")

    asyncio.run(run())


def test_malformed_environment_does_not_expose_input(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Suppress configuration parser details in startup errors."""
    with pytest.raises(
        ValueError,
        match="Invalid VictoriaLogs source configuration",
    ) as error:
        parse_sources("malformed-private-password")
    assert "private-password" not in str(error.value)
