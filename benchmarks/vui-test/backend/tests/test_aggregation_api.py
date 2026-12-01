"""HTTP behavior tests for the aggregate API."""

import asyncio
from datetime import UTC, datetime

import httpx
from asgi_app import create_app

from modules.search.contracts import (
    AggregateQuerySpec,
    FieldSpec,
    HitsSeries,
    HitsSpec,
    LogEvent,
    QuerySpec,
)
from modules.search.service import Search


class AggregateApiVictoriaLogs:
    """Return deterministic aggregate rows for the HTTP contract."""

    async def query_logs(self, spec: QuerySpec) -> list[LogEvent]:
        return [LogEvent(fields={"_msg": spec.query})]

    async def query_hits(self, spec: HitsSpec) -> HitsSeries:
        return HitsSeries((spec.start,), (1,), 1)

    async def query_fields(self, spec: FieldSpec) -> tuple[str, ...]:
        return ("_msg",)

    async def query_aggregate(
        self,
        spec: AggregateQuerySpec,
    ) -> list[dict[str, str | int | float | bool | None]]:
        return [{"service": "api", "metric_0": "10"}]


def test_aggregate_endpoint_returns_public_batch_snapshot() -> None:
    """Expose bounded aggregate results through the public API."""

    async def run() -> httpx.Response:
        adapter = AggregateApiVictoriaLogs()
        app = create_app(
            search=Search(
                client=adapter,
                aggregate_client=adapter,
                clock=lambda: datetime(2026, 9, 4, 9, 0, tzinfo=UTC),
                request_id_factory=lambda: "aggregate-1",
                source_id="default",
            )
        )
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
            transport=transport, base_url="http://test"
        ) as client:
            return await client.post(
                "/api/v1/search/aggregate",
                json={
                    "query": 'service:="api"',
                    "time_range": {"type": "relative", "duration": "15m"},
                    "widgets": [
                        {
                            "widget_id": "widget-a",
                            "filter_clause": "",
                            "data": {
                                "groupings": [
                                    {
                                        "id": "group-service",
                                        "kind": "field",
                                        "field_name": "service",
                                        "interval": None,
                                    }
                                ],
                                "metrics": [
                                    {
                                        "id": "metric-count",
                                        "aggregator": "count",
                                        "field_name": None,
                                        "percentile": None,
                                    }
                                ],
                                "sort": [],
                                "row_limit": 10,
                            },
                        }
                    ],
                },
            )

    response = asyncio.run(run())
    assert response.status_code == 200
    payload = response.json()
    assert payload["request_id"] == "aggregate-1"
    assert payload["source_id"] == "default"
    assert payload["results"] == [
        {
            "status": "ready",
            "widget_id": "widget-a",
            "rows": [{"values": {"group-service": "api", "metric-count": 10}}],
            "truncated": False,
            "total_groups": 1,
            "time_intervals": [],
        }
    ]


def test_aggregate_endpoint_rejects_duplicate_widget_ids() -> None:
    """Keep aggregate batches structurally valid at the transport boundary."""

    async def run() -> httpx.Response:
        adapter = AggregateApiVictoriaLogs()
        transport = httpx.ASGITransport(
            app=create_app(search=Search(client=adapter, aggregate_client=adapter))
        )
        async with httpx.AsyncClient(
            transport=transport, base_url="http://test"
        ) as client:
            return await client.post(
                "/api/v1/search/aggregate",
                json={
                    "query": "service: api",
                    "time_range": {"type": "relative", "duration": "15m"},
                    "widgets": [
                        {
                            "widget_id": "dup",
                            "filter_clause": "",
                            "data": {
                                "groupings": [],
                                "metrics": [
                                    {
                                        "id": "metric-1",
                                        "aggregator": "count",
                                        "field_name": None,
                                        "percentile": None,
                                    }
                                ],
                                "sort": [],
                                "row_limit": None,
                            },
                        },
                        {
                            "widget_id": "dup",
                            "filter_clause": "",
                            "data": {
                                "groupings": [],
                                "metrics": [
                                    {
                                        "id": "metric-2",
                                        "aggregator": "count",
                                        "field_name": None,
                                        "percentile": None,
                                    }
                                ],
                                "sort": [],
                                "row_limit": None,
                            },
                        },
                    ],
                },
            )

    response = asyncio.run(run())
    assert response.status_code == 400
