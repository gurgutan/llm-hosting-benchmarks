"""Exercise mixed grouping transport, compilation, and row normalization."""

import asyncio
from urllib.parse import parse_qs

import httpx
import pytest
from asgi_app import create_app

from modules.search.service import Search
from modules.search.victorialogs.client import VictoriaLogsClient


def _payload(groupings: list[dict[str, str | None]]) -> dict[str, object]:
    """Build a fixed-range public aggregation request."""
    return {
        "query": "*",
        "time_range": {
            "type": "absolute",
            "start": "2026-09-08T05:30:00Z",
            "end": "2026-09-08T05:31:00Z",
        },
        "widgets": [
            {
                "widget_id": "mixed",
                "filter_clause": 'level:in("INFO","WARN")',
                "data": {
                    "groupings": groupings,
                    "metrics": [{"id": "count", "aggregator": "count"}],
                    "sort": [],
                    "row_limit": None,
                },
            }
        ],
    }


async def _post(payload: dict[str, object], queries: list[str]) -> httpx.Response:
    """Run the API against synthetic upstream JSON Lines."""

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/select/logsql/query"
        queries.append(parse_qs(request.content.decode())["query"][0])
        return httpx.Response(
            200,
            content=(
                b'{"_time":"2026-09-08T05:30:00Z","level":"INFO","metric_0":"2"}\n'
                b'{"_time":"2026-09-08T05:30:00Z","level":"WARN","metric_0":"3"}\n'
                b'{"_time":"2026-09-08T05:30:10Z","level":"INFO","metric_0":"1"}\n'
            ),
        )

    async with httpx.AsyncClient(
        base_url="https://victorialogs.test",
        transport=httpx.MockTransport(handler),
    ) as upstream:
        adapter = VictoriaLogsClient(client=upstream, max_response_bytes=256 * 1024)
        app = create_app(search=Search(client=adapter, aggregate_client=adapter))
        async with httpx.AsyncClient(
            base_url="http://test",
            transport=httpx.ASGITransport(app=app),
        ) as client:
            return await client.post("/api/v1/search/aggregate", json=payload)


@pytest.mark.parametrize("time_first", [True, False])
def test_mixed_grouping_preserves_time_field_and_count(time_first: bool) -> None:
    """Accept both grouping orders and retain each category at the same timestamp."""
    groups: list[dict[str, str | None]] = [
        {"id": "time", "kind": "time", "field_name": "_time", "interval": "10s"},
        {
            "id": "field",
            "kind": "field",
            "field_name": "level",
            "interval": None,
        },
    ]
    if not time_first:
        groups.reverse()
    queries: list[str] = []
    response = asyncio.run(_post(_payload(groups), queries))
    assert response.status_code == 200, response.text
    assert len(queries) == 1
    assert queries[0].endswith(' | sort by ("_time") limit 2001')
    assert response.json()["results"] == [
        {
            "widget_id": "mixed",
            "status": "ready",
            "truncated": False,
            "total_groups": 3,
            "time_intervals": [
                {
                    "grouping_id": "time",
                    "requested_interval": "10s",
                    "resolved_interval": "10s",
                    "resolution_reason": None,
                    "bucket_count": 6,
                }
            ],
            "rows": [
                {
                    "values": {
                        "time": "2026-09-08T05:30:00Z",
                        "field": "INFO",
                        "count": 2,
                    }
                },
                {"values": {"time": "2026-09-08T05:30:00Z", "field": "WARN", "count": 3}},
                {
                    "values": {
                        "time": "2026-09-08T05:30:10Z",
                        "field": "INFO",
                        "count": 1,
                    }
                },
            ],
        }
    ]


def test_two_time_groupings_are_rejected_without_upstream_call() -> None:
    """Keep duplicate time dimensions outside the supported contract."""
    groups: list[dict[str, str | None]] = [
        {"id": "first", "kind": "time", "field_name": "_time", "interval": "10s"},
        {"id": "second", "kind": "time", "field_name": "_time", "interval": "1m"},
    ]
    queries: list[str] = []
    response = asyncio.run(_post(_payload(groups), queries))
    assert response.status_code == 400
    assert queries == []
