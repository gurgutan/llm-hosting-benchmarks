"""Verify aggregation limit semantics through HTTP and the streaming adapter."""

import asyncio
import json
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs

import httpx
import pytest
from asgi_app import create_app

from modules.search.service import Search
from modules.search.victorialogs.client import VictoriaLogsClient


def _payload(groupings: list[dict[str, str]], limit: object) -> dict[str, object]:
    return {
        "query": "*",
        "time_range": {
            "type": "absolute",
            "start": "2026-09-08T05:00:00Z",
            "end": "2026-09-08T08:00:00Z",
        },
        "widgets": [
            {
                "widget_id": "test",
                "filter_clause": (
                    'service:in("a","b")'
                    if any(group["kind"] == "time" for group in groupings)
                    else "service:in("
                    + ",".join(json.dumps(f"v{i}") for i in range(501))
                    + ")"
                )
                if any(group["kind"] == "field" for group in groupings)
                else "",
                "data": {
                    "groupings": groupings,
                    "metrics": [{"id": "count", "aggregator": "count"}],
                    "row_limit": limit,
                },
            }
        ],
    }


async def _post(
    payload: dict[str, object],
    rows: list[dict[str, str]],
    requests: list[dict[str, list[str]]],
    max_bytes: int = 256 * 1024,
) -> httpx.Response:
    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(parse_qs(request.content.decode()))
        return httpx.Response(200, content="\n".join(json.dumps(row) for row in rows))

    async with httpx.AsyncClient(
        base_url="https://victorialogs.test",
        transport=httpx.MockTransport(handler),
    ) as upstream:
        adapter = VictoriaLogsClient(upstream, aggregate_max_response_bytes=max_bytes)
        app = create_app(search=Search(client=adapter, aggregate_client=adapter))
        async with httpx.AsyncClient(
            base_url="http://test",
            transport=httpx.ASGITransport(app),
        ) as client:
            return await client.post("/api/v1/search/aggregate", json=payload)


@pytest.mark.parametrize("total", [500, 501])
def test_field_limit_500_and_explicit_truncation(total: int) -> None:
    """Return all requested categories and distinguish one excess row."""
    groups = [{"id": "service", "kind": "field", "field_name": "service"}]
    rows = [{"service": f"v{index}", "metric_0": "1"} for index in range(total)]
    requests: list[dict[str, list[str]]] = []
    response = asyncio.run(_post(_payload(groups, 500), rows, requests))
    assert response.status_code == 200
    result = response.json()["results"][0]
    assert result["status"] == "ready"
    assert len(result["rows"]) == 500
    assert result["truncated"] is (total > 500)
    assert result["total_groups"] == total
    assert requests[0]["limit"] == ["2001"]
    assert requests[0]["query"][0].endswith(" | limit 2001")



def test_sorted_group_query_limits_complete_result_before_display_slice() -> None:
    """Send sorting upstream with G + 1, independently of the display limit."""
    groups = [{"id": "service", "kind": "field", "field_name": "service"}]
    payload = _payload(groups, 1)
    widgets = payload["widgets"]
    assert isinstance(widgets, list)
    widget = widgets[0]
    widget["data"]["sort"] = [{"target_id": "count", "direction": "descending"}]
    requests: list[dict[str, list[str]]] = []
    rows = [
        {"service": "v0", "metric_0": "7"},
        {"service": "v1", "metric_0": "3"},
    ]
    result = asyncio.run(_post(payload, rows, requests)).json()["results"][0]
    assert result["status"] == "ready"
    assert result["total_groups"] == 2 and result["truncated"]
    assert result["rows"] == [{"values": {"service": "v0", "count": 7}}]
    assert requests[0]["limit"] == ["2001"]
    assert requests[0]["query"][0].endswith("sort by (metric_0 desc) limit 2001")


def test_scalar_query_uses_two_row_sentinel_in_http_and_query() -> None:
    """Keep the separate scalar bound when no grouping is requested."""
    requests: list[dict[str, list[str]]] = []
    response = asyncio.run(_post(_payload([], None), [{"metric_0": "1"}], requests))
    assert response.json()["results"][0]["status"] == "ready"
    assert requests[0]["limit"] == ["2"]
    assert requests[0]["query"][0].endswith(" | limit 2")

@pytest.mark.parametrize("time_first", [True, False])
@pytest.mark.parametrize("limit", [None, 1, 500])
def test_time_series_retain_both_range_edges(
    time_first: bool, limit: int | None
) -> None:
    """Ignore row limits for two complete series in either grouping order."""
    groups = [
        {"id": "time", "kind": "time", "field_name": "_time", "interval": "1m"},
        {"id": "service", "kind": "field", "field_name": "service"},
    ]
    if not time_first:
        groups.reverse()
    start = datetime(2026, 9, 8, 5, tzinfo=UTC)
    rows = [
        {
            "_time": (start + timedelta(minutes=index)).isoformat(),
            "service": service,
            "metric_0": "1",
        }
        for index in range(180)
        for service in ("a", "b")
    ]
    requests: list[dict[str, list[str]]] = []
    response = asyncio.run(_post(_payload(groups, limit), rows, requests))
    assert response.status_code == 200
    result = response.json()["results"][0]
    assert result["status"] == "ready" and not result["truncated"]
    assert len(result["rows"]) == 360
    for service in ("a", "b"):
        series = [
            row["values"]
            for row in result["rows"]
            if row["values"]["service"] == service
        ]
        assert series[0]["time"] == rows[0]["_time"]
        assert series[-1]["time"] == rows[-1]["_time"]
        assert sum(row["count"] for row in series) == 180
    assert requests[0]["limit"] == ["2001"]
    assert requests[0]["query"][0].endswith("limit 2001")
    assert result["total_groups"] == 360


@pytest.mark.parametrize("limit", [0, -1, 1.5, True])
def test_invalid_limits_are_rejected_before_upstream(limit: object) -> None:
    """Require a positive integer at the public API boundary."""
    groups = [{"id": "service", "kind": "field", "field_name": "service"}]
    requests: list[dict[str, list[str]]] = []
    response = asyncio.run(_post(_payload(groups, limit), [], requests))
    assert response.status_code == 400
    assert not requests


def test_time_response_byte_limit_is_an_error_not_partial_success() -> None:
    """Discard rows received before a technical response-size failure."""
    groups = [{"id": "time", "kind": "time", "field_name": "_time", "interval": "1m"}]
    rows = [{"_time": str(index), "metric_0": "1"} for index in range(20)]
    response = asyncio.run(_post(_payload(groups, None), rows, [], max_bytes=100))
    assert response.status_code == 200
    result = response.json()["results"][0]
    assert result["status"] == "error"
    assert result["code"] == "UPSTREAM_RESPONSE_TOO_LARGE"
    assert "rows" not in result
