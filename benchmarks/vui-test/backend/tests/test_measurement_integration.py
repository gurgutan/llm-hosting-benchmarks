"""Verify the measurement contract on the integrated REQ-49–54 runtime."""

import asyncio
import json

import pytest
from integration import performance_runner
from integration.performance_mock import DisconnectApplication, mock_client
from integration.performance_runner import MeasurementRunner, Measurements
from integration.performance_workload import (
    FIXED_ANCHOR,
    MeasurementConfig,
    Workload,
    workloads,
)


async def _measure(config: MeasurementConfig) -> tuple[dict, dict]:
    async with mock_client(config.faults) as (client, upstream):
        runner = MeasurementRunner(client, config, "victorialogs", fixed_time=True)
        summary = await runner.run({"fixture": "synthetic-response-v2"})
    stats = {
        "calls": upstream.calls,
        "active": upstream.active,
        "peak": upstream.peak_active,
        "scenarios": dict(upstream.scenarios),
    }
    assert upstream.search is not None
    assert upstream.search._singleflight.inflight_count == 0
    assert upstream.search._singleflight._closed
    return summary, stats


def _assert_healthy(summary: dict) -> None:
    assert not summary["bounded_timeout"]
    for row in summary["results"]:
        expected = "policy_refusal" if row["expected_code"] else "success"
        assert row["outcomes"] == {
            expected: row["concurrency"] * summary["config"]["waves"]
        }, row
        assert row["verified_range_responses"] == row["http_latency"]["samples"]
        assert row["actual_time_range"] == row["requested_time_range"]
        assert row["failed_latency"]["samples"] == 0
        if row["expected_code"]:
            assert row["accepted_latency"]["samples"] == 0
            assert (
                row["policy_refusal_latency"]["samples"]
                == row["http_latency"]["samples"]
            )
            assert row["response_rows"] == 0
        else:
            assert row["policy_refusal_latency"]["samples"] == 0
            assert row["accepted_latency"]["samples"] == row["http_latency"]["samples"]
    assert summary["upstream_metrics"]["available"]
    assert all(row["value"] == 0 for row in summary["upstream_metrics"]["final_gauges"])


@pytest.mark.parametrize("api_profile", ["split", "legacy"])
def test_healthy_smoke_keeps_policy_latencies_and_api_contours_separate(
    api_profile: str,
) -> None:
    config = MeasurementConfig(api_profile=api_profile, waves=1)
    summary, stats = asyncio.run(_measure(config))
    _assert_healthy(summary)
    expected_actions = sum(case.concurrency for case in workloads("smoke", api_profile))
    assert summary["http_calls"] == expected_actions + 4
    assert 0 < stats["calls"] < expected_actions
    assert stats["active"] == 0 and 0 < stats["peak"] <= 4
    attempts = sum(
        row["value"]
        for row in summary["upstream_metrics"]["deltas"]
        if row["metric"] == "vui_upstream_requests_total"
    )
    assert attempts == stats["calls"]
    assert summary["metadata"]["api_profile"] == api_profile
    assert summary["metadata"]["query_limits"]["count_deadline_seconds"] == 2
    assert summary["metadata"]["query_limits"]["aggregate_max_groups"] == 2000
    assert summary["metadata"]["query_limits"]["max_aggregation_buckets"] == 1000
    operations = {row["operation"] for row in summary["results"]}
    assert ("hits" in operations and "page" in operations) == (api_profile == "split")
    for row in summary["results"]:
        assert (row["time_to_page"] is not None) == (row["operation"] == "page")
        assert (row["legacy_combined_latency"] is not None) == (
            row["operation"] == "search"
        )
    encoded = json.dumps(summary, allow_nan=False)
    for private in (
        "synthetic request",
        "container_service",
        "_msg",
        "query_hash",
        "source_id",
        "00000000000000000000000000000001",
    ):
        assert private not in encoded


def test_matrix_executes_finite_scopes_and_records_actual_coarsened_intervals() -> None:
    summary, stats = asyncio.run(_measure(MeasurementConfig(profile="matrix", waves=1)))
    _assert_healthy(summary)
    assert stats["active"] == 0
    assert {row["duration"] for row in summary["results"]} == {
        "15m",
        "1h",
        "6h",
        "24h",
        "96h",
    }
    assert {row["concurrency"] for row in summary["results"]} == {1, 5, 20}
    intervals = [
        interval
        for row in summary["results"]
        for interval in row["actual_time_intervals"]
    ]
    assert {interval["requested_interval"] for interval in intervals} == {"auto", "1s"}
    assert any(
        interval["resolution_reason"] == "bucket_budget" for interval in intervals
    )
    assert all(interval["bucket_count"] <= 1000 for interval in intervals)
    assert all(
        row["expected_code"] == "AGGREGATION_HEAVY_RANGE_EXCEEDED"
        for row in summary["results"]
        if row["operation"] in {"percentile", "cardinality"} and row["seconds"] > 3600
    )


def test_unproved_grouping_executes_but_unproved_cardinality_is_refused() -> None:
    async def run() -> None:
        cases = [case for case in workloads("smoke") if case.unproved_scope]
        assert [case.operation for case in cases] == ["field", "cardinality"]
        async with mock_client() as (client, upstream):
            runner = MeasurementRunner(
                client, MeasurementConfig(waves=1), "victorialogs", fixed_time=True
            )
            for case, expected, calls in zip(
                cases, ("success", "policy_refusal"), (1, 0), strict=True
            ):
                assert case.widget_scope == "unproved"
                assert case.payload("victorialogs", anchor=FIXED_ANCHOR)["widgets"][0][
                    "filter_clause"
                ] == ""
                previous_calls = upstream.calls
                result = Measurements()
                await runner._sample(case, result)
                assert result.outcomes == {expected: 1}
                assert upstream.calls - previous_calls == calls
                if case.expected_code:
                    assert result.policy_codes == {case.expected_code: 1}

    asyncio.run(run())


def test_faults_saturate_distinct_keys_and_share_duplicate_producers_without_leaks() -> (
    None
):
    summary, stats = asyncio.run(_measure(MeasurementConfig(waves=1, faults=True)))
    assert not summary["bounded_timeout"] and stats["active"] == 0
    assert stats["peak"] <= 4
    assert (
        stats["scenarios"]["distinct_slow"] > stats["scenarios"]["duplicate_slow"] == 1
    )
    assert stats["scenarios"]["overload"] == 1
    failures = [row for row in summary["results"] if row["fault"] != "none"]
    assert len(failures) == 3
    assert all(row["failed_latency"]["samples"] > 0 for row in failures)
    assert all(row["accepted_latency"]["samples"] == 0 for row in failures)
    metrics = summary["upstream_metrics"]["deltas"]
    assert any(
        row["metric"] == "vui_upstream_cancellations_total" and row["value"] > 0
        for row in metrics
    )
    assert any(
        row["metric"] == "vui_upstream_requests_total"
        and row["labels"].get("status") == "queue_full"
        for row in metrics
    )
    assert all(row["value"] == 0 for row in summary["upstream_metrics"]["final_gauges"])


def test_mock_context_drains_a_producer_before_closing_its_source() -> None:
    async def run() -> None:
        async with mock_client(faults=True) as (client, upstream):
            case = Workload("page", "broad", "15m", 900, "manual", 1, fault="slow")
            request = asyncio.create_task(
                client.post(
                    case.endpoint,
                    json=case.payload("victorialogs", anchor=FIXED_ANCHOR),
                )
            )
            async with asyncio.timeout(1):
                while upstream.active != 1:
                    await asyncio.sleep(0)
        with pytest.raises(asyncio.CancelledError):
            await request
        assert upstream.active == 0
        assert upstream.search is not None and upstream.search._singleflight._closed
        assert upstream.search._singleflight.inflight_count == 0

    asyncio.run(run())


def test_runner_wall_clock_expiration_drains_real_search_producers(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    case = next(
        case for case in workloads("smoke", faults=True) if case.key_mode == "distinct"
    )
    monkeypatch.setattr(performance_runner, "workloads", lambda *_: (case,))

    async def run() -> None:
        errors = []
        loop = asyncio.get_running_loop()
        loop.set_exception_handler(lambda _, context: errors.append(context))
        async with mock_client(faults=True) as (client, upstream):
            await client.get("/api/v1/version")
            summary = await MeasurementRunner(
                client,
                MeasurementConfig(waves=1, faults=True, max_seconds=0.03),
                "victorialogs",
                fixed_time=True,
            ).run({})
            assert summary["bounded_timeout"]
            assert summary["results"][0]["outcomes"].get("cancelled", 0) > 0
            assert summary["results"][0]["accepted_latency"]["samples"] == 0
        assert upstream.calls > 0 and upstream.active == 0 and upstream.peak_active <= 4
        assert upstream.search is not None
        assert upstream.search._singleflight.inflight_count == 0
        assert upstream.search._singleflight._closed
        await asyncio.sleep(0)
        assert not errors
        assert not any(
            "ASGIHandler." in getattr(task.get_coro(), "__qualname__", "")
            for task in asyncio.all_tasks()
        )

    asyncio.run(run())


@pytest.mark.parametrize("cleanup_error", [False, True])
def test_mock_disconnect_drains_repeated_cancellation_and_observes_cleanup_errors(
    cleanup_error: bool,
) -> None:
    async def run() -> None:
        started, draining, release, done = (asyncio.Event() for _ in range(4))

        async def application(scope, receive, send):
            started.set()
            assert await receive() == {"type": "http.disconnect"}
            draining.set()
            await release.wait()
            done.set()
            if cleanup_error:
                raise RuntimeError("synthetic cleanup failure")

        async def receive():
            await asyncio.Event().wait()

        async def send(message):
            raise AssertionError("Disconnected dispatch should not send a response")

        application_wrapper = DisconnectApplication(application)
        request = asyncio.create_task(application_wrapper({}, receive, send))
        await started.wait()
        request.cancel()
        await draining.wait()
        request.cancel()
        await asyncio.sleep(0)
        assert not request.done() and not done.is_set()
        release.set()
        expected_error = RuntimeError if cleanup_error else asyncio.CancelledError
        with pytest.raises(expected_error):
            await request
        assert done.is_set() and not application_wrapper.requests
        await application_wrapper.aclose()

    asyncio.run(run())


def test_explicit_anchor_matches_every_absolute_scope_across_repeated_runs() -> None:
    config = MeasurementConfig(waves=2, anchor="2026-10-01T04:00:00+04:00")
    one, _ = asyncio.run(_measure(config))
    two, _ = asyncio.run(_measure(config))
    _assert_healthy(one)
    _assert_healthy(two)
    assert (
        one["metadata"]["absolute_anchor"]
        == two["metadata"]["absolute_anchor"]
        == FIXED_ANCHOR.isoformat()
    )
    assert [row["actual_time_range"] for row in one["results"]] == [
        row["actual_time_range"] for row in two["results"]
    ]
