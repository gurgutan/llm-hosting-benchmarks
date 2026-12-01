"""Verify bounded measurement configuration, privacy, and malformed responses."""

import asyncio
import json

import httpx
import pytest
from integration.performance_metrics import metric_delta, metric_snapshot
from integration.performance_runner import (
    MeasurementFailure,
    MeasurementRunner,
    Measurements,
)
from integration.performance_workload import (
    FIXED_ANCHOR,
    MeasurementConfig,
    Workload,
    percentiles,
    validate_loopback_url,
    workloads,
)

from modules.search.schemas import (
    AggregateBatchRequestInput,
    SearchHitsRequestInput,
    SearchPageRequestInput,
    SearchRequestInput,
)
from modules.search.streams import STREAM_ID


@pytest.mark.parametrize(
    "value",
    [
        "https://remote.test",
        "http://localhost",
        "http://127.0.0.1:0",
        "http://user:secret@127.0.0.1",
        "http://127.0.0.1/private",
        "http://127.0.0.1/?query=private",
        "http://127.0.0.1/#private",
        "file:///tmp/api",
        "http://127.0.0.1:99999",
    ],
)
def test_measurement_rejects_implicit_or_unsafe_network_targets(value: str) -> None:
    with pytest.raises(ValueError):
        validate_loopback_url(value)


@pytest.mark.parametrize("api_profile", ["split", "legacy"])
def test_measurement_accepts_explicit_loopback_and_bounded_matrix(
    api_profile: str,
) -> None:
    assert validate_loopback_url("http://127.0.0.1:8080/") == "http://127.0.0.1:8080"
    assert validate_loopback_url("https://[::1]:8443") == "https://[::1]:8443"
    config = MeasurementConfig(profile="matrix", api_profile=api_profile)
    cases = workloads(config.profile, config.api_profile)
    assert {case.concurrency for case in cases} == {1, 5, 20}
    assert {case.duration for case in cases} == {"15m", "1h", "6h", "24h", "96h"}
    assert {case.scope for case in cases} == {
        "broad",
        "stream",
        "stream_id",
        "field",
        "phrase",
        "negative",
    }
    assert {case.mode for case in cases} == {"manual", "refresh"}
    assert {case.page for case in cases if case.operation in {"search", "page"}} == {
        1,
        10,
        100,
    }
    assert (
        sum(case.concurrency for case in cases) * config.waves + 4 <= config.max_calls
    )
    for case in cases:
        model = {
            "search": SearchRequestInput,
            "page": SearchPageRequestInput,
            "hits": SearchHitsRequestInput,
        }.get(case.operation, AggregateBatchRequestInput)
        payload = case.payload("victorialogs", anchor=FIXED_ANCHOR)
        model.model_validate(payload)
        assert payload["time_range"]["type"] == "absolute"
        if case.scope == "stream_id":
            assert STREAM_ID.fullmatch(payload["query"].removeprefix("_stream_id:"))


@pytest.mark.parametrize(
    "kwargs",
    [
        {"max_calls": 3},
        {"profile": "unknown"},
        {"api_profile": "private"},
        {"waves": True},
        {"waves": 6},
        {"max_seconds": float("nan")},
        {"max_seconds": 10**1000},
        {"max_seconds": True},
        {"request_seconds": 11},
        {"max_response_bytes": 3},
        {"anchor": "2026-10-01"},
        {"anchor": "0001-01-01T00:00:00Z"},
        {"anchor": "private"},
        {"faults": "private"},
    ],
)
def test_measurement_validates_all_work_budgets_before_execution(kwargs: dict) -> None:
    with pytest.raises((ValueError, TypeError)):
        MeasurementConfig(**kwargs)


def test_percentiles_report_units_and_sample_count() -> None:
    assert percentiles([4, 1, 3, 2]) == {
        "samples": 4,
        "p50_ms": 2,
        "p95_ms": 4,
        "p99_ms": 4,
    }
    assert percentiles([]) == {
        "samples": 0,
        "p50_ms": None,
        "p95_ms": None,
        "p99_ms": None,
    }


@pytest.mark.parametrize("concurrency", [0, 21, True])
def test_adapted_workload_cannot_bypass_the_runner_concurrency_cap(concurrency) -> None:
    with pytest.raises(ValueError, match="concurrency"):
        Workload("page", "broad", "15m", 900, "manual", concurrency)


@pytest.mark.parametrize("number", [str(10**1000), "1e999"])
def test_preflight_drops_oversized_numeric_limits_without_overflow(number: str) -> None:
    async def run() -> None:
        def respond(request: httpx.Request) -> httpx.Response:
            if request.url.path == "/api/v1/version":
                return httpx.Response(200, json={"backend_version": "0.1.21"})
            return httpx.Response(
                200,
                content='{"sources":[{"id":"test"}],"query_limits":{"max_range_seconds":'
                + number
                + ',"count_deadline_seconds":2,"private":9}}',
            )

        async with httpx.AsyncClient(
            base_url="http://test", transport=httpx.MockTransport(respond)
        ) as client:
            runner = MeasurementRunner(
                client, MeasurementConfig(waves=1), "test", fixed_time=True
            )
            assert await runner._preflight() == "0.1.21"
            assert runner.query_limits == {"count_deadline_seconds": 2}
            assert runner.calls == 2

    asyncio.run(run())


@pytest.mark.parametrize(
    "patch",
    [
        {"hits": None},
        {"hits": {"total": 0}},
        {"timings_ms": {}},
        {"timings_ms": {"total": 0, "logs": 0, "hits": False}},
        {"timings_ms": {"total": 0, "logs": 0.5, "hits": 0}},
    ],
)
def test_malformed_combined_response_never_enters_accepted_latency(patch: dict) -> None:
    async def run() -> None:
        case = Workload("search", "broad", "15m", 900, "manual", 1)
        payload = {
            "resolved_time_range": case.payload("test", anchor=FIXED_ANCHOR)[
                "time_range"
            ],
            "logs": [],
            "hits": {"timestamps": [], "values": [], "total": 0},
            "timings_ms": {"total": 0, "logs": 0, "hits": 0},
        } | patch
        async with httpx.AsyncClient(
            base_url="http://test",
            transport=httpx.MockTransport(lambda _: httpx.Response(200, json=payload)),
        ) as client:
            runner = MeasurementRunner(
                client,
                MeasurementConfig(waves=1, api_profile="legacy"),
                "test",
                fixed_time=True,
            )
            result = Measurements()
            await runner._sample(case, result)
            summary = result.summary(case, runner.anchor)
        assert summary["outcomes"] == {"protocol": 1}
        assert summary["accepted_latency"]["samples"] == 0
        assert summary["failed_latency"]["samples"] == 1

    asyncio.run(run())


@pytest.mark.parametrize("api_profile", ["split", "legacy"])
def test_missing_legacy_interval_metadata_is_explicitly_unavailable(
    api_profile: str,
) -> None:
    async def run() -> None:
        case = Workload(
            "time_field", "broad", "96h", 345600, "manual", 1, interval="1d"
        )
        payload = {
            "resolved_time_range": case.payload("test", anchor=FIXED_ANCHOR)[
                "time_range"
            ],
            "results": [{"widget_id": "measurement", "status": "ready", "rows": []}],
        }
        async with httpx.AsyncClient(
            base_url="http://test",
            transport=httpx.MockTransport(lambda _: httpx.Response(200, json=payload)),
        ) as client:
            runner = MeasurementRunner(
                client,
                MeasurementConfig(waves=1, api_profile=api_profile),
                "test",
                fixed_time=True,
            )
            result = Measurements()
            await runner._sample(case, result)
            summary = result.summary(case, runner.anchor)
        assert summary["outcomes"] == {
            "success" if api_profile == "legacy" else "protocol": 1
        }
        assert (
            not summary["interval_metadata_available"]
            and summary["actual_time_intervals"] == []
        )

    asyncio.run(run())


def test_measurement_extracts_only_safe_finite_metric_values() -> None:
    content = """vui_upstream_requests_total{kind="query",status="success"} 2
vui_upstream_requests_total{kind="aggregate",status="heavy_capacity"} 1
vui_upstream_requests_total{kind="private-query",status="success"} 9
vui_upstream_requests_total{kind="query",status="private-secret"} 9
vui_upstream_requests_total{kind="query",status="success",source_id="private"} 9
vui_parsed_bytes_total{kind="query"} NaN
arbitrary_private_metric{query="private"} 9
"""
    snapshot = metric_snapshot(content)
    assert sorted(snapshot.values()) == [1, 2]
    summary = metric_delta({}, snapshot)
    assert "private" not in json.dumps(summary)
    assert summary["available"]
    assert metric_delta(snapshot, {})["deltas"] == []
    assert metric_delta(snapshot, {})["counter_reset"] is True
    assert metric_delta(None, snapshot)["available"] is False
    assert (
        metric_delta(snapshot, {key: 0.0 for key in snapshot})["counter_reset"] is True
    )


@pytest.mark.parametrize(
    ("path", "value"),
    [
        ("/api/v1/version", []),
        ("/api/v1/version", None),
        ("/api/v1/version", {"backend_version": "private"}),
        ("/api/v1/sources", []),
        ("/api/v1/sources", "private"),
        ("/api/v1/sources", {"sources": [{"id": "test"}], "query_limits": []}),
    ],
)
def test_malformed_preflight_stops_with_a_safe_category(
    path: str, value: object
) -> None:
    async def run() -> None:
        calls = []

        def respond(request: httpx.Request) -> httpx.Response:
            calls.append(request.url.path)
            if request.url.path == path:
                return httpx.Response(200, json=value)
            return httpx.Response(200, json={"backend_version": "0.1.21"})

        async with httpx.AsyncClient(
            base_url="http://test", transport=httpx.MockTransport(respond)
        ) as client:
            runner = MeasurementRunner(
                client, MeasurementConfig(waves=1), "test", fixed_time=True
            )
            with pytest.raises(MeasurementFailure, match="^protocol$"):
                await runner.run({})
        assert all(
            not call.endswith(("/page", "/hits", "/aggregate")) for call in calls
        )

    asyncio.run(run())


@pytest.mark.parametrize("poison", [False, True])
def test_actual_interval_provenance_drops_extra_fields_and_rejects_unknown_values(
    poison: bool,
) -> None:
    async def run() -> None:
        case = Workload("time_field", "broad", "15m", 900, "manual", 1)
        interval = {
            "grouping_id": "time",
            "requested_interval": "1s",
            "resolved_interval": "2m",
            "resolution_reason": "private" if poison else "bucket_budget",
            "bucket_count": 8,
            "query": "private",
            "source_id": "private",
        }
        payload = {
            "resolved_time_range": case.payload("test", anchor=FIXED_ANCHOR)[
                "time_range"
            ]
            | {},
            "results": [
                {
                    "widget_id": "measurement",
                    "status": "ready",
                    "rows": [],
                    "time_intervals": [interval],
                }
            ],
        }
        async with httpx.AsyncClient(base_url="http://test") as client:
            runner = MeasurementRunner(
                client, MeasurementConfig(waves=1), "test", fixed_time=True
            )
            result = Measurements()
            if poison:
                with pytest.raises(MeasurementFailure, match="^protocol$"):
                    runner._count_payload(case, payload, result)
            else:
                assert runner._count_payload(case, payload, result) == "success"
                interval["resolution_reason"] = None
                assert runner._count_payload(case, payload, result) == "success"
            assert "private" not in json.dumps(result.summary(case, runner.anchor))

    asyncio.run(run())


def test_measurement_wall_clock_budget_settles_all_started_requests() -> None:
    active = 0

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal active
        if request.url.path == "/api/v1/version":
            return httpx.Response(200, json={"backend_version": "0.1.21"})
        if request.url.path == "/api/v1/sources":
            return httpx.Response(200, json={"sources": [{"id": "test"}]})
        if request.url.path == "/metrics":
            return httpx.Response(404)
        active += 1
        try:
            await asyncio.sleep(1)
            return httpx.Response(200)
        finally:
            active -= 1

    async def run() -> dict:
        async with httpx.AsyncClient(
            base_url="http://test", transport=httpx.MockTransport(handler)
        ) as client:
            return await MeasurementRunner(
                client, MeasurementConfig(max_seconds=0.02), "test", fixed_time=True
            ).run({})

    summary = asyncio.run(run())
    assert active == 0
    assert summary["bounded_timeout"]
    assert summary["results"][0]["outcomes"] == {"cancelled": 1}
    assert summary["results"][0]["accepted_latency"]["samples"] == 0
    assert summary["http_calls"] == 4
    assert summary["upstream_metrics"]["available"] is False


def test_measurement_response_size_budget_discards_large_contents() -> None:
    async def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/v1/version":
            return httpx.Response(200, json={"backend_version": "0.1.21"})
        if request.url.path == "/api/v1/sources":
            return httpx.Response(200, json={"sources": [{"id": "test"}]})
        if request.url.path == "/metrics":
            return httpx.Response(404)
        return httpx.Response(200, content=b"private" * 200)

    async def run() -> dict:
        async with httpx.AsyncClient(
            base_url="http://test", transport=httpx.MockTransport(handler)
        ) as client:
            return await MeasurementRunner(
                client,
                MeasurementConfig(waves=1, max_response_bytes=1024),
                "test",
                fixed_time=True,
            ).run({})

    summary = asyncio.run(run())
    assert all(
        row["outcomes"] == {"response_limit": row["concurrency"]}
        for row in summary["results"]
    )
    assert all(row["accepted_latency"]["samples"] == 0 for row in summary["results"])
    assert "private" not in json.dumps(summary)
