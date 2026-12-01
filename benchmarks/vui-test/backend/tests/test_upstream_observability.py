"""Verify bounded queue and operation metrics across admission lifecycle outcomes."""

import asyncio
from dataclasses import replace
from datetime import UTC, datetime
from time import perf_counter

import httpx
import pytest
from integration.performance_metrics import metric_delta, metric_snapshot

from modules.core.middleware import _metric_path
from modules.core.observability import (
    observe_http,
    observe_operation,
    observe_queue_wait,
    render_metrics,
)
from modules.search.contracts import HitsSpec
from modules.search.victorialogs.client import VictoriaLogsClient
from modules.search.victorialogs.errors import VictoriaLogsError


def test_metrics_keep_unknown_paths_and_metric_values_bounded() -> None:
    assert _metric_path("/private-query") == "unknown"
    assert _metric_path("/api/v1/search") == "/api/v1/search"
    assert _metric_path("/api/v1/search/page") == "/api/v1/search/page"
    assert _metric_path("/api/v1/search/hits") == "/api/v1/search/hits"
    assert (
        _metric_path("/api/v1/workspaces/private-id")
        == "/api/v1/workspaces/{identifier}"
    )
    observe_operation("private-kind", "private-status", perf_counter())
    observe_queue_wait("private-kind", "private-outcome", perf_counter())
    observe_http("private-method", _metric_path("/private-query"), 799, perf_counter())
    metrics = render_metrics()[0].decode()
    assert "private-kind" not in metrics
    assert "private-status" not in metrics
    assert "private-outcome" not in metrics
    assert "private-method" not in metrics
    assert "private-query" not in metrics


def test_queue_wait_and_operation_duration_include_rejection_deadline_and_cancel() -> (
    None
):
    before = metric_snapshot(render_metrics()[0].decode())

    async def run() -> None:
        entered, release = asyncio.Event(), asyncio.Event()

        async def handler(request: httpx.Request) -> httpx.Response:
            entered.set()
            await release.wait()
            return httpx.Response(
                200, json={"hits": [{"timestamps": [], "values": [], "total": 0}]}
            )

        async with httpx.AsyncClient(
            base_url="http://test", transport=httpx.MockTransport(handler)
        ) as client:
            adapter = VictoriaLogsClient(client, max_concurrent=1, max_queued=1)
            spec = HitsSpec(
                "*",
                datetime(2026, 10, 1, tzinfo=UTC),
                datetime(2026, 10, 1, 0, 15, tzinfo=UTC),
                "1m",
                1,
            )
            first = asyncio.create_task(adapter.query_hits(spec))
            await entered.wait()
            with pytest.raises(TimeoutError):
                await adapter.query_hits(replace(spec, deadline=perf_counter() + 0.01))
            queued = asyncio.create_task(adapter.query_hits(spec))
            await asyncio.sleep(0)
            with pytest.raises(VictoriaLogsError) as rejected:
                await adapter.query_hits(spec)
            assert rejected.value.code == "UPSTREAM_QUEUE_FULL"
            queued.cancel()
            with pytest.raises(asyncio.CancelledError):
                await queued
            release.set()
            await first

    asyncio.run(run())
    changes = metric_delta(before, metric_snapshot(render_metrics()[0].decode()))
    values = {
        (row["metric"], tuple(sorted(row["labels"].items()))): row["value"]
        for row in changes["deltas"]
    }
    for outcome in ("acquired", "deadline", "cancelled", "queue_full"):
        assert (
            values[
                (
                    "vui_upstream_queue_wait_seconds_count",
                    (("kind", "hits"), ("outcome", outcome)),
                )
            ]
            == 1
        )
    for status in ("success", "deadline", "cancelled", "upstream_queue_full"):
        assert (
            values[
                (
                    "vui_upstream_operation_duration_seconds_count",
                    (("kind", "hits"), ("status", status)),
                )
            ]
            == 1
        )
    for status in ("success", "deadline_queue", "cancelled", "queue_full"):
        assert (
            values[
                (
                    "vui_upstream_requests_total",
                    (("kind", "hits"), ("status", status)),
                )
            ]
            == 1
        )
    assert values[("vui_upstream_cancellations_total", (("kind", "hits"),))] == 1
    assert all(row["value"] == 0 for row in changes["final_gauges"])
    queue_sum = values[
        (
            "vui_upstream_queue_wait_seconds_sum",
            (("kind", "hits"), ("outcome", "deadline")),
        )
    ]
    operation_sum = values[
        (
            "vui_upstream_operation_duration_seconds_sum",
            (("kind", "hits"), ("status", "deadline")),
        )
    ]
    assert 0 < queue_sum <= operation_sum
