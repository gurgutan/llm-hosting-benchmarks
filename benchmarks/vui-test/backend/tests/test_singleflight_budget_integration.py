"""Verify shared source work retains independent HTTP and aggregate contracts."""

import asyncio
import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs

import httpx
import pytest
from asgi_app import create_app

from modules.search.aggregation.budgets import AggregationBudgets
from modules.search.service import Search
from modules.search.streams import StreamCatalog
from modules.search.victorialogs.client import VictoriaLogsClient

START = datetime(2026, 10, 1, tzinfo=UTC)
END = START + timedelta(minutes=1)
SCOPE = 'service:in("api","worker")'
STREAM_ID = "0" * 47 + "1"


class GatedTransport:
    """Expose upstream admission and cancellation while holding source responses."""

    def __init__(self, rows: list[dict], *, echo_query: bool = False) -> None:
        self.rows = rows
        self.echo_query = echo_query
        self.release = asyncio.Event()
        self.started: asyncio.Queue[str] = asyncio.Queue()
        self.calls: list[tuple[str, dict[str, list[str]]]] = []
        self.active = 0
        self.cancelled = 0

    async def __call__(self, request: httpx.Request) -> httpx.Response:
        """Return synthetic JSON Lines or hits only after explicit release."""
        form = parse_qs(request.content.decode())
        self.calls.append((request.url.path, form))
        self.started.put_nowait(request.url.path)
        self.active += 1
        try:
            await self.release.wait()
        except asyncio.CancelledError:
            self.cancelled += 1
            raise
        finally:
            self.active -= 1
        if request.url.path.endswith("/hits"):
            return httpx.Response(
                200,
                json={
                    "hits": [
                        {"timestamps": [START.isoformat()], "values": [3], "total": 3}
                    ]
                },
            )
        rows = [{"_msg": form["query"][0]}] if self.echo_query else self.rows
        return httpx.Response(200, content="\n".join(json.dumps(row) for row in rows))

    async def wait_started(self, count: int = 1) -> list[str]:
        """Fail promptly if an expected producer never reaches the transport."""
        async with asyncio.timeout(2):
            return [await self.started.get() for _ in range(count)]


@asynccontextmanager
async def _http(search: Search) -> AsyncIterator[httpx.AsyncClient]:
    async with httpx.AsyncClient(
        base_url="http://test", transport=httpx.ASGITransport(app=create_app(search))
    ) as client:
        try:
            yield client
        finally:
            await search.aclose()


async def _joined(search: Search, count: int) -> None:
    # Aggregate batches schedule source subscribers after assigning their HTTP IDs.
    async with asyncio.timeout(1):
        while (
            sum(flight.subscribers for flight in search._singleflight._entries.values())
            != count
        ):
            await asyncio.sleep(0)


def _page_payload(end: datetime = END) -> dict:
    return {
        "query": "service:=api",
        "time_range": {
            "type": "absolute",
            "start": START.isoformat(),
            "end": end.isoformat(),
        },
    }


def _aggregate_payload(
    widget_id: str,
    *,
    aggregator: str = "count",
    grouped: bool = False,
    interval: str | None = None,
    end: datetime = END,
) -> dict:
    metric: dict = {"id": f"metric-{widget_id}", "aggregator": aggregator}
    if aggregator in {"percentile", "cardinality"}:
        metric["field_name"] = "duration" if aggregator == "percentile" else "service"
    if aggregator == "percentile":
        metric["percentile"] = 0.95
    groupings = []
    if interval is not None:
        groupings.append(
            {
                "id": f"bucket-{widget_id}",
                "kind": "time",
                "field_name": "_time",
                "interval": interval,
            }
        )
    if grouped:
        groupings.append(
            {"id": f"series-{widget_id}", "kind": "field", "field_name": "service"}
        )
    return {
        **_page_payload(end),
        "query": "*",
        "widgets": [
            {
                "widget_id": widget_id,
                "filter_clause": SCOPE
                if grouped or aggregator == "cardinality"
                else "",
                "data": {
                    "groupings": groupings,
                    "metrics": [metric],
                    "row_limit": 1,
                },
            }
        ],
    }


@pytest.mark.parametrize("operation", ["page", "hits"])
def test_http_independent_operations_share_source_and_keep_request_ids(
    operation: str,
) -> None:
    """Collapse duplicate pages or counts without sharing their HTTP envelopes."""

    async def run() -> None:
        gate = GatedTransport([{"_msg": f"event-{index}"} for index in range(3)])
        ids = iter(("first", "second"))
        async with httpx.AsyncClient(
            base_url="https://synthetic.test", transport=httpx.MockTransport(gate)
        ) as upstream:
            search = Search(
                VictoriaLogsClient(upstream), request_id_factory=lambda: next(ids)
            )
            async with _http(search) as client:
                payload = _page_payload()
                if operation == "page":
                    payload["limit"] = 2
                tasks = [
                    asyncio.create_task(
                        client.post(f"/api/v1/search/{operation}", json=payload)
                    )
                    for _ in range(2)
                ]
                await _joined(search, 2)
                assert await gate.wait_started() == [
                    f"/select/logsql/{'query' if operation == 'page' else 'hits'}"
                ]
                assert len(gate.calls) == gate.active == 1
                gate.release.set()
                responses = await asyncio.gather(*tasks)
        assert all(response.status_code == 200 for response in responses)
        first, second = (response.json() for response in responses)
        assert {first["request_id"], second["request_id"]} == {"first", "second"}
        assert first["resolved_time_range"] == second["resolved_time_range"]
        assert first["source_id"] == second["source_id"] == "victorialogs"
        if operation == "page":
            assert first["logs"] == second["logs"] == gate.rows[:2]
            assert first["has_next"] is second["has_next"] is True
            assert gate.calls[0][1]["limit"] == ["3"]
        else:
            assert first["hits"] == second["hits"]
            assert first["hits"]["total"] == 3
        assert gate.cancelled == 0

    asyncio.run(run())


@pytest.mark.parametrize("operation", ["page", "hits"])
def test_http_cancelling_one_subscriber_preserves_the_other(operation: str) -> None:
    """Keep the adapter request alive after one HTTP subscriber disconnects."""

    async def run() -> None:
        gate = GatedTransport([{"_msg": "surviving event"}])
        ids = iter(("cancelled", "survivor"))
        async with httpx.AsyncClient(
            base_url="https://synthetic.test", transport=httpx.MockTransport(gate)
        ) as upstream:
            search = Search(
                VictoriaLogsClient(upstream), request_id_factory=lambda: next(ids)
            )
            async with _http(search) as client:
                first = asyncio.create_task(
                    client.post(f"/api/v1/search/{operation}", json=_page_payload())
                )
                await gate.wait_started()
                second = asyncio.create_task(
                    client.post(f"/api/v1/search/{operation}", json=_page_payload())
                )
                await _joined(search, 2)
                first.cancel()
                with pytest.raises(asyncio.CancelledError):
                    await first
                assert gate.active == 1 and gate.cancelled == 0
                assert not second.done() and len(gate.calls) == 1
                gate.release.set()
                response = await second
        assert response.status_code == 200, response.text
        payload = response.json()
        assert payload["request_id"] == "survivor"
        if operation == "page":
            assert payload["logs"] == gate.rows
        else:
            assert payload["hits"]["total"] == 3
        assert gate.active == gate.cancelled == 0

    asyncio.run(run())


def test_http_page_keys_retain_offset_sort_filter_and_stream_scope() -> None:
    """Execute distinct compiled scopes concurrently while sharing an exact repeat."""

    async def run() -> None:
        gate = GatedTransport([], echo_query=True)
        variants = [
            {},
            {"offset": 100},
            {"sort_field": "service"},
            {"sort_direction": "ascending"},
            {"filter_clause": "level:=error"},
            {"stream_ids": [STREAM_ID], "stream_revision": StreamCatalog().revision},
            {},
        ]
        async with httpx.AsyncClient(
            base_url="https://synthetic.test", transport=httpx.MockTransport(gate)
        ) as upstream:
            search = Search(
                VictoriaLogsClient(upstream, max_concurrent=None, max_queued=None)
            )
            async with _http(search) as client:
                tasks = [
                    asyncio.create_task(
                        client.post(
                            "/api/v1/search/page", json={**_page_payload(), **variant}
                        )
                    )
                    for variant in variants
                ]
                await _joined(search, len(variants))
                await gate.wait_started(6)
                assert gate.active == len(gate.calls) == 6
                gate.release.set()
                responses = await asyncio.gather(*tasks)
        assert all(response.status_code == 200 for response in responses)
        bodies = [response.json() for response in responses]
        assert len({body["request_id"] for body in bodies}) == 7
        queries = [body["logs"][0]["_msg"] for body in bodies]
        assert queries[0] == queries[-1]
        assert len(set(queries)) == 6
        assert queries[0].endswith('sort by ("_time" desc) offset 0 limit 101')
        assert queries[1].endswith("offset 100 limit 101")
        assert 'sort by ("service" desc)' in queries[2]
        assert 'sort by ("_time" asc)' in queries[3]
        assert "(service:=api) AND (level:=error)" in queries[4]
        assert f"(service:=api) AND (_stream_id:in({STREAM_ID}))" in queries[5]
        assert {form["query"][0] for _, form in gate.calls} == set(queries)

    asyncio.run(run())


def test_duplicate_percentiles_use_one_heavy_permit_and_one_upstream_call() -> None:
    """Deduplicate before the one-permit heavy and aggregate admission queues."""

    async def run() -> None:
        gate = GatedTransport([{"metric_0": "42.5"}])
        async with httpx.AsyncClient(
            base_url="https://synthetic.test", transport=httpx.MockTransport(gate)
        ) as upstream:
            adapter = VictoriaLogsClient(upstream)
            search = Search(
                adapter,
                max_concurrent_aggregates=1,
                aggregation_budgets=AggregationBudgets(
                    heavy_max_concurrent=1, heavy_max_queued=1
                ),
            )
            async with _http(search) as client:
                tasks = [
                    asyncio.create_task(
                        client.post(
                            "/api/v1/search/aggregate",
                            json=_aggregate_payload(
                                str(index), aggregator="percentile"
                            ),
                        )
                    )
                    for index in range(4)
                ]
                await _joined(search, 4)
                await gate.wait_started()
                assert len(gate.calls) == gate.active == adapter._heavy_inflight == 1
                assert search._heavy_admission._capacity.locked()
                assert search._heavy_admission._waiting == adapter._waiting == 0
                gate.release.set()
                responses = await asyncio.gather(*tasks)
                assert not search._heavy_admission._capacity.locked()
                assert adapter._heavy_inflight == 0
        assert len(gate.calls) == 1
        assert 'quantile(0.95, "duration")' in gate.calls[0][1]["query"][0]
        assert all(response.status_code == 200 for response in responses)
        bodies = [response.json() for response in responses]
        assert len({body["request_id"] for body in bodies}) == 4
        for index, body in enumerate(bodies):
            result = body["results"][0]
            assert result["status"] == "ready", result
            assert result["widget_id"] == str(index)
            assert result["rows"] == [{"values": {f"metric-{index}": 42.5}}]

    asyncio.run(run())


def test_fixed_and_auto_steps_share_rows_but_keep_widget_resolution_metadata() -> None:
    """Share equal compiled UTC steps after coarsening without losing caller intent."""

    async def run() -> None:
        end = START + timedelta(seconds=6000)
        rows = [
            {
                "_time": (START + timedelta(seconds=index * 120))
                .isoformat()
                .replace("+00:00", "Z"),
                "service": service,
                "metric_0": str(index + 1),
            }
            for index in range(50)
            for service in ("api", "worker")
        ]
        gate = GatedTransport(rows)
        async with httpx.AsyncClient(
            base_url="https://synthetic.test", transport=httpx.MockTransport(gate)
        ) as upstream:
            search = Search(
                VictoriaLogsClient(upstream),
                max_aggregation_buckets=50,
                aggregation_budgets=AggregationBudgets(max_groups=100),
            )
            async with _http(search) as client:
                tasks = [
                    asyncio.create_task(
                        client.post(
                            "/api/v1/search/aggregate",
                            json=_aggregate_payload(
                                widget, interval=interval, grouped=True, end=end
                            ),
                        )
                    )
                    for widget, interval in (("fixed", "1s"), ("auto", "auto"))
                ]
                await _joined(search, 2)
                await gate.wait_started()
                assert len(gate.calls) == gate.active == 1
                gate.release.set()
                responses = await asyncio.gather(*tasks)
        assert all(response.status_code == 200 for response in responses)
        assert "_time:2m" in gate.calls[0][1]["query"][0]
        assert gate.calls[0][1]["limit"] == ["101"]
        assert responses[0].json()["request_id"] != responses[1].json()["request_id"]
        for response, widget, interval in zip(
            responses, ("fixed", "auto"), ("1s", "auto"), strict=True
        ):
            result = response.json()["results"][0]
            assert result["status"] == "ready", result
            assert result["widget_id"] == widget and not result["truncated"]
            assert result["time_intervals"] == [
                {
                    "grouping_id": f"bucket-{widget}",
                    "requested_interval": interval,
                    "resolved_interval": "2m",
                    "resolution_reason": "bucket_budget",
                    "bucket_count": 50,
                }
            ]
            assert result["rows"] == [
                {
                    "values": {
                        f"bucket-{widget}": row["_time"],
                        f"series-{widget}": row["service"],
                        f"metric-{widget}": int(row["metric_0"]),
                    }
                }
                for row in rows
            ]

    asyncio.run(run())


@pytest.mark.parametrize(
    ("aggregator", "rows", "code"),
    [
        (
            "count",
            [{"service": "outside", "metric_0": "1"}],
            "AGGREGATION_SCOPE_VIOLATION",
        ),
        (
            "cardinality",
            [{"metric_0": "2.0000000000000001"}],
            "AGGREGATION_CARDINALITY_EXCEEDED",
        ),
    ],
)
def test_shared_rows_preserve_each_subscribers_finite_budget_error(
    aggregator: str, rows: list[dict], code: str
) -> None:
    """Validate shared raw rows independently and never publish partial widget data."""

    async def run() -> None:
        gate = GatedTransport(rows)
        async with httpx.AsyncClient(
            base_url="https://synthetic.test", transport=httpx.MockTransport(gate)
        ) as upstream:
            search = Search(VictoriaLogsClient(upstream))
            async with _http(search) as client:
                tasks = [
                    asyncio.create_task(
                        client.post(
                            "/api/v1/search/aggregate",
                            json=_aggregate_payload(
                                widget,
                                aggregator=aggregator,
                                grouped=aggregator == "count",
                            ),
                        )
                    )
                    for widget in ("first", "second")
                ]
                await _joined(search, 2)
                await gate.wait_started()
                assert len(gate.calls) == gate.active == 1
                gate.release.set()
                responses = await asyncio.gather(*tasks)
        assert all(response.status_code == 200 for response in responses)
        assert responses[0].json()["request_id"] != responses[1].json()["request_id"]
        for response, widget in zip(responses, ("first", "second"), strict=True):
            result = response.json()["results"][0]
            assert result["widget_id"] == widget
            assert result["status"] == "error" and result["code"] == code
            assert not result["retryable"] and "rows" not in result

    asyncio.run(run())
