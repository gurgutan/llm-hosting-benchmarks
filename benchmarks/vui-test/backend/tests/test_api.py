"""HTTP behavior tests for the prototype API."""

import asyncio
import json
from datetime import UTC, datetime
from unittest.mock import AsyncMock, patch

import httpx
from asgi_app import create_app
from django.test import RequestFactory
from django.urls import resolve

from modules.search.contracts import (
    FieldSpec,
    FieldValue,
    FieldValueSpec,
    HitsSeries,
    HitsSpec,
    LogEvent,
    QuerySpec,
)
from modules.search.errors import SearchError
from modules.search.service import Search
from vui import __version__

type Message = dict
type Scope = dict


class ApiVictoriaLogs:
    """Return deterministic source data at the external adapter seam."""

    async def query_logs(self, spec: QuerySpec) -> list[LogEvent]:
        return [
            LogEvent(
                fields={
                    "_time": spec.end.isoformat(),
                    "_msg": "request complete",
                    "elapsed_time": 215,
                }
            )
        ]

    async def query_hits(self, spec: HitsSpec) -> HitsSeries:
        return HitsSeries(timestamps=(spec.start,), values=(1,), total=1)

    async def query_fields(self, spec: FieldSpec) -> tuple[str, ...]:
        return ("_msg", "elapsed_time")[: spec.limit]

    async def query_field_values(self, spec: FieldValueSpec) -> tuple[FieldValue, ...]:
        return (FieldValue("INFO", 2), FieldValue("ERROR", 1))[: spec.limit]


def test_search_endpoint_returns_public_snapshot() -> None:
    """Expose the fixed logs and hits response without transport details."""

    async def run() -> httpx.Response:
        search = Search(
            ApiVictoriaLogs(),
            clock=lambda: datetime(2026, 9, 3, 10, 0, tzinfo=UTC),
            request_id_factory=lambda: "request-1",
            source_id="default",
        )
        app = create_app(search=search)
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
            transport=transport,
            base_url="http://test",
        ) as client:
            return await client.post(
                "/api/v1/search",
                json={
                    "query": "container_service: api",
                    "time_range": {"type": "relative", "duration": "15m"},
                    "limit": 200,
                },
            )

    response = asyncio.run(run())
    assert response.status_code == 200
    payload = response.json()
    assert payload["request_id"] == "request-1"
    assert payload["source_id"] == "default"
    assert payload["resolved_time_range"] == {
        "start": "2026-09-03T09:45:00Z",
        "end": "2026-09-03T10:00:00Z",
    }
    assert payload["logs"][0]["_msg"] == "request complete"
    assert payload["hits"]["total"] == 1
    assert payload["warnings"] == []
    assert set(payload["timings_ms"]) == {"total", "logs", "hits"}


def test_build_version_endpoint_returns_backend_release_version() -> None:
    """Expose the version baked into the backend module at the public route."""
    request = RequestFactory().get("/api/v1/version")
    view = resolve(request.path).func
    response = asyncio.run(view(request))
    assert response.status_code == 200
    assert json.loads(response.content) == {"backend_version": __version__}
    assert response["Cache-Control"] == "no-store"


def test_context_endpoint_returns_absolute_event_window() -> None:
    """Expose context logs over the backend-defined event window."""

    async def run() -> httpx.Response:
        search = Search(
            ApiVictoriaLogs(),
            request_id_factory=lambda: "context-1",
            source_id="default",
        )
        transport = httpx.ASGITransport(app=create_app(search=search))
        async with httpx.AsyncClient(
            transport=transport,
            base_url="http://test",
        ) as client:
            return await client.post(
                "/api/v1/search/context",
                json={
                    "query": "container_service: api",
                    "event_time": "2026-09-03T09:59:58Z",
                    "limit": 11,
                },
            )

    response = asyncio.run(run())
    assert response.status_code == 200
    assert response.json()["resolved_time_range"] == {
        "start": "2026-09-03T09:59:53Z",
        "end": "2026-09-03T10:00:03Z",
    }
    assert response.json()["logs"][0]["_msg"] == "request complete"


def test_fields_endpoint_returns_bounded_names() -> None:
    """Expose field names only through an explicit bounded request."""

    async def run() -> httpx.Response:
        search = Search(ApiVictoriaLogs(), request_id_factory=lambda: "fields-1")
        transport = httpx.ASGITransport(app=create_app(search=search))
        async with httpx.AsyncClient(
            transport=transport,
            base_url="http://test",
        ) as client:
            return await client.post(
                "/api/v1/search/fields",
                json={
                    "query": "container_service: api",
                    "time_range": {"type": "relative", "duration": "15m"},
                    "limit": 50,
                },
            )

    response = asyncio.run(run())
    assert response.status_code == 200
    assert response.json()["fields"] == ["_msg", "elapsed_time"]


def test_field_values_endpoint_marks_truncated_values() -> None:
    """Expose value suggestions through a bounded public response."""

    async def run() -> httpx.Response:
        transport = httpx.ASGITransport(
            app=create_app(search=Search(ApiVictoriaLogs()))
        )
        async with httpx.AsyncClient(
            transport=transport, base_url="http://test"
        ) as client:
            return await client.post(
                "/api/v1/search/field-values",
                json={
                    "query": "container_service: api",
                    "time_range": {"type": "relative", "duration": "15m"},
                    "field": "level",
                    "limit": 1,
                },
            )

    response = asyncio.run(run())
    assert response.status_code == 200
    assert response.json()["values"] == [{"value": "INFO", "hits": 2}]
    assert response.json()["truncated"] is True


def test_source_error_uses_safe_public_contract() -> None:
    """Return a normalized failure without exposing source response details."""

    class FailingVictoriaLogs(ApiVictoriaLogs):
        async def query_logs(self, spec: QuerySpec) -> list[LogEvent]:
            raise SearchError(
                "UPSTREAM_AUTH_ERROR",
                "VictoriaLogs authentication failed",
            )

    async def run() -> httpx.Response:
        transport = httpx.ASGITransport(
            app=create_app(search=Search(FailingVictoriaLogs()))
        )
        async with httpx.AsyncClient(
            transport=transport,
            base_url="http://test",
        ) as client:
            return await client.post(
                "/api/v1/search",
                json={
                    "query": "*",
                    "time_range": {"type": "relative", "duration": "15m"},
                    "limit": 200,
                },
            )

    response = asyncio.run(run())
    assert response.status_code == 502
    assert response.json() == {
        "error_code": 1101,
        "error_message": "VictoriaLogs authentication failed",
        "error_details": {"code": "UPSTREAM_AUTH_ERROR", "retryable": False},
    }
    assert "Authorization" not in response.text


def test_readiness_requires_initialized_search() -> None:
    """Report unavailable until the environment-backed Search is initialized."""

    async def run() -> httpx.Response:
        transport = httpx.ASGITransport(app=create_app())
        async with httpx.AsyncClient(
            transport=transport,
            base_url="http://test",
        ) as client:
            return await client.get("/api/v1/health/ready")

    response = asyncio.run(run())
    assert response.status_code == 503
    assert response.json() == {"status": "not_ready"}


def test_readiness_accepts_initialized_search() -> None:
    """Report ready when the Search interface is installed."""

    async def run() -> httpx.Response:
        transport = httpx.ASGITransport(
            app=create_app(search=Search(ApiVictoriaLogs()))
        )
        with patch(
            "modules.core.views.database_ready",
            new=AsyncMock(return_value=True),
        ):
            async with httpx.AsyncClient(
                transport=transport,
                base_url="http://test",
            ) as client:
                return await client.get("/api/v1/health/ready")

    response = asyncio.run(run())
    assert response.status_code == 200
    assert response.json() == {"status": "ready"}


def test_metrics_endpoint_reports_search_request() -> None:
    """Expose bounded application metrics without query or log contents."""

    async def run() -> httpx.Response:
        transport = httpx.ASGITransport(
            app=create_app(search=Search(ApiVictoriaLogs()))
        )
        async with httpx.AsyncClient(
            transport=transport,
            base_url="http://test",
        ) as client:
            await client.post(
                "/api/v1/search",
                json={
                    "query": "secret_field: private-value",
                    "time_range": {"type": "relative", "duration": "15m"},
                    "limit": 200,
                },
            )
            return await client.get("/metrics")

    response = asyncio.run(run())
    assert response.status_code == 200
    assert (
        'vui_http_requests_total{method="POST",path="/api/v1/search",status="200"}'
        in response.text
    )
    assert "private-value" not in response.text


def _post_scope(path: str, body: bytes) -> Scope:
    return {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": path,
        "raw_path": path.encode(),
        "query_string": b"",
        "headers": [
            (b"host", b"test"),
            (b"content-type", b"application/json"),
            (b"content-length", str(len(body)).encode()),
        ],
        "client": ("127.0.0.1", 1234),
        "server": ("test", 80),
        "root_path": "",
    }
