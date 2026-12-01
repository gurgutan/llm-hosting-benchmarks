"""Run opt-in query-path measurements on mock or explicitly selected loopback API."""

import asyncio
import hashlib
import json
import os
import subprocess
from pathlib import Path

import httpx
import pytest
from integration.performance_mock import mock_client
from integration.performance_runner import MeasurementFailure, MeasurementRunner
from integration.performance_workload import MeasurementConfig, validate_loopback_url


def _metadata(mode: str, faults: bool) -> dict:
    backend = Path(__file__).parents[2]
    digest = hashlib.sha256()
    paths = sorted((backend / "modules").rglob("*.py")) + sorted(
        Path(__file__).parent.glob("performance_*.py")
    )
    paths += sorted((backend / "vui").rglob("*.py")) + [
        Path(__file__),
        backend / "tests/asgi_app.py",
        backend / "tests/conftest.py",
    ]
    for path in paths:
        digest.update(str(path.relative_to(backend)).encode())
        digest.update(path.read_bytes())
    revision = subprocess.run(
        ["git", "rev-parse", "HEAD"],
        cwd=backend,
        check=True,
        capture_output=True,
        text=True,
        timeout=2,
    ).stdout.strip()
    changed = subprocess.run(
        ["git", "status", "--porcelain", "--untracked-files=normal"],
        cwd=backend,
        check=True,
        capture_output=True,
        text=True,
        timeout=2,
    ).stdout
    return {
        "suite": "query-path-req55-v2",
        "git_revision": revision,
        "tree_state": "dirty" if changed else "clean",
        "source_digest_sha256": digest.hexdigest(),
        "transport": mode,
        "fixture": "synthetic-response-v2" if mode == "mock" else "unknown",
        "fault_profile": "bounded-faults" if faults else "healthy",
        "victorialogs_version": "not_applicable" if mode == "mock" else "unknown",
        "resources": "not_measured",
        "dataset": "not_measured",
        "ingestion": "not_measured",
        "slo": "not_set",
        "telemetry_scope": "process_local",
    }


async def _measure(mode: str, config: MeasurementConfig, faults: bool) -> dict:
    metadata = _metadata(mode, faults)
    if mode == "mock":
        async with mock_client(faults) as (client, upstream):
            summary = await MeasurementRunner(
                client, config, "victorialogs", fixed_time=True
            ).run(metadata)
        summary["mock_upstream"] = {
            "calls": upstream.calls,
            "peak_active": upstream.peak_active,
            "active_at_end": upstream.active,
            "scenario_calls": dict(sorted(upstream.scenarios.items())),
            "transport_limits": dict(upstream.transport_limits),
            "retained_producers_at_end": upstream.search._singleflight.inflight_count
            if upstream.search
            else None,
        }
        return summary
    if os.environ.get("VUI_PERFORMANCE_ALLOW_READ_ONLY") != "1":
        raise MeasurementFailure("loopback_requires_explicit_read_only_opt_in")
    if not os.environ.get("VUI_PERFORMANCE_SOURCE_ID"):
        raise MeasurementFailure("loopback_requires_explicit_source")
    url = validate_loopback_url(os.environ.get("VUI_PERFORMANCE_URL", ""))
    async with httpx.AsyncClient(
        base_url=url, trust_env=False, follow_redirects=False
    ) as client:
        return await MeasurementRunner(
            client, config, os.environ["VUI_PERFORMANCE_SOURCE_ID"], fixed_time=False
        ).run(metadata)


@pytest.mark.skipif(
    os.environ.get("VUI_PERFORMANCE_MODE") not in {"mock", "loopback"},
    reason="set VUI_PERFORMANCE_MODE=mock for a bounded synthetic measurement",
)
def test_query_path_measurement() -> None:
    """Save a bounded JSON summary and fail safely on runner or workload errors."""
    try:
        faults = os.environ.get("VUI_PERFORMANCE_FAULTS") == "1"
        config = MeasurementConfig(
            profile=os.environ.get("VUI_PERFORMANCE_PROFILE", "smoke"),
            api_profile=os.environ.get("VUI_PERFORMANCE_API_PROFILE", "split"),
            anchor=os.environ.get("VUI_PERFORMANCE_ANCHOR"),
            faults=faults,
            waves=int(os.environ.get("VUI_PERFORMANCE_WAVES", "2")),
        )
        if faults and os.environ["VUI_PERFORMANCE_MODE"] != "mock":
            raise MeasurementFailure("faults_are_mock_only")
        summary = asyncio.run(
            _measure(os.environ["VUI_PERFORMANCE_MODE"], config, faults)
        )
        output = Path(
            os.environ.get("VUI_PERFORMANCE_OUTPUT", "/tmp/vui-query-performance.json")
        )
        output.write_text(json.dumps(summary, indent=2, allow_nan=False) + "\n")
    except (
        MeasurementFailure,
        OSError,
        ValueError,
        TypeError,
        httpx.HTTPError,
        subprocess.SubprocessError,
    ):
        pytest.fail(
            "measurement failed; check explicit configuration and local fixture",
            pytrace=False,
        )
    assert not summary["bounded_timeout"], "measurement exhausted its wall-clock budget"
    if not faults:
        assert all(
            set(item["outcomes"])
            <= ({"policy_refusal"} if item["expected_code"] else {"success"})
            for item in summary["results"]
        ), (
            "measurement contained failed, partial or truncated API results; inspect numeric summary"
        )
    if os.environ["VUI_PERFORMANCE_MODE"] == "mock":
        assert summary["mock_upstream"]["active_at_end"] == 0
        assert summary["mock_upstream"]["retained_producers_at_end"] == 0
