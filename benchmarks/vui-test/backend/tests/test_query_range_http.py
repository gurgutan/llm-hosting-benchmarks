"""Verify range protection through the real HTTP and VictoriaLogs boundaries."""

import asyncio
from datetime import UTC, datetime
from urllib.parse import parse_qs

import httpx
import pytest
from asgi_app import create_app

from modules.search.service import Search
from modules.search.victorialogs.client import VictoriaLogsClient

OPERATIONS = (
    ("/api/v1/search", {}),
    ("/api/v1/search/page", {}),
    ("/api/v1/search", {"offset": 100, "limit": 100}),
    ("/api/v1/search", {"offset": 0, "limit": 10000}),
    ("/api/v1/search/fields", {}),
    ("/api/v1/search/field-values", {"field": "service"}),
    (
        "/api/v1/search/aggregate",
        {
            "widgets": [
                {
                    "widget_id": "count",
                    "data": {
                        "groupings": [],
                        "metrics": [{"id": "count", "aggregator": "count"}],
                        "sort": [],
                        "row_limit": 10,
                    },
                }
            ]
        },
    ),
)


@pytest.mark.parametrize(("path", "extra"), OPERATIONS)
@pytest.mark.parametrize(
    ("time_range", "code"),
    [
        (None, "QUERY_RANGE_INVALID"),
        ({"type": "absolute", "start": "2026-09-14T00:00:00Z"}, "QUERY_RANGE_INVALID"),
        ({"type": "absolute", "start": "bad", "end": "bad"}, "QUERY_RANGE_INVALID"),
        (
            {
                "type": "absolute",
                "start": "2026-09-18T00:00:00Z",
                "end": "2026-09-14T00:00:00Z",
            },
            "QUERY_RANGE_INVALID",
        ),
        ({"type": "relative", "duration": "97h"}, "QUERY_RANGE_EXCEEDED"),
        (
            {
                "type": "absolute",
                "start": "2026-09-14T00:00:00Z",
                "end": "2026-09-18T00:00:00.000001Z",
            },
            "QUERY_RANGE_EXCEEDED",
        ),
    ],
)
def test_invalid_http_ranges_never_reach_upstream(
    path, extra, time_range, code
) -> None:
    """Reject malformed and excessive ranges independently of the browser."""

    async def run() -> None:
        calls = []

        def respond(request: httpx.Request) -> httpx.Response:
            calls.append(request)
            return httpx.Response(200, content=b"{}\n")

        async with httpx.AsyncClient(
            base_url="http://synthetic", transport=httpx.MockTransport(respond)
        ) as upstream:
            app = create_app(Search(VictoriaLogsClient(upstream)))
            async with httpx.AsyncClient(
                base_url="http://test", transport=httpx.ASGITransport(app=app)
            ) as client:
                body = {"query": "*", **extra}
                if time_range is not None:
                    body["time_range"] = time_range
                response = await client.post(path, json=body)
        assert response.status_code == 400
        assert response.json()["error_details"]["code"] == code
        assert response.json()["error_details"]["retryable"] is False
        assert not calls

    asyncio.run(run())


@pytest.mark.parametrize(("path", "extra"), OPERATIONS)
@pytest.mark.parametrize("relative", [False, True])
def test_exact_limit_is_bounded_at_every_http_operation(path, extra, relative) -> None:
    """Propagate both exact 96-hour boundaries through each public operation."""

    async def run() -> None:
        calls = []

        def respond(request: httpx.Request) -> httpx.Response:
            form = parse_qs(request.content.decode())
            calls.append(form)
            assert form["start"] == ["2026-09-14T00:00:00Z"]
            assert form["end"] == ["2026-09-18T00:00:00Z"]
            endpoint = request.url.path.rsplit("/", 1)[-1]
            if endpoint == "hits":
                return httpx.Response(200, json={"hits": []})
            if endpoint in {"field_names", "field_values"}:
                return httpx.Response(200, json={"values": []})
            return httpx.Response(200, content=b"")

        async with httpx.AsyncClient(
            base_url="http://synthetic", transport=httpx.MockTransport(respond)
        ) as upstream:
            app = create_app(
                Search(
                    VictoriaLogsClient(upstream),
                    clock=lambda: datetime(2026, 9, 18, tzinfo=UTC),
                )
            )
            async with httpx.AsyncClient(
                base_url="http://test", transport=httpx.ASGITransport(app=app)
            ) as client:
                time_range = (
                    {"type": "relative", "duration": "96h"}
                    if relative
                    else {
                        "type": "absolute",
                        "start": "2026-09-14T00:00:00Z",
                        "end": "2026-09-18T00:00:00Z",
                    }
                )
                response = await client.post(
                    path,
                    json={
                        "query": "*",
                        "time_range": time_range,
                        **extra,
                    },
                )
        assert response.status_code == 200
        assert len(calls) == (2 if path == "/api/v1/search" else 1)

    asyncio.run(run())
