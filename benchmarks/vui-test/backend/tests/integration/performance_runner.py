"""Measure API subscribers while preserving bounded policy and timing strata."""

import asyncio
import json
import math
import re
from collections import Counter
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime, timedelta
from time import perf_counter

import httpx
from integration.performance_metrics import MetricKey, metric_delta, metric_snapshot
from integration.performance_workload import (
    FIXED_ANCHOR,
    MeasurementConfig,
    Workload,
    parse_anchor,
    percentiles,
    workloads,
)

_LIMITS = {
    "max_range_seconds",
    "max_page_offset",
    "search_deadline_seconds",
    "count_deadline_seconds",
    "aggregate_deadline_seconds",
    "max_aggregation_buckets",
    "aggregate_max_series",
    "aggregate_max_groups",
    "heavy_aggregate_max_range_seconds",
    "heavy_aggregate_max_concurrent",
    "heavy_aggregate_max_queued",
}
_POLICY_CODES = {
    "AGGREGATION_SCOPE_REQUIRED",
    "AGGREGATION_CARDINALITY_SCOPE_REQUIRED",
    "AGGREGATION_HEAVY_RANGE_EXCEEDED",
    "AGGREGATION_SERIES_EXCEEDED",
    "AGGREGATION_GROUPS_EXCEEDED",
    "AGGREGATION_CARDINALITY_EXCEEDED",
    "AGGREGATION_SCOPE_VIOLATION",
}
_INTERVAL = re.compile(r"[1-9][0-9]{0,8}[smhd]")


class MeasurementFailure(Exception):
    """Report only a bounded category, without upstream content."""


def _object(body: bytes) -> dict:
    try:
        value = json.loads(body)
    except ValueError, UnicodeError:
        raise MeasurementFailure("protocol") from None
    if not isinstance(value, dict):
        raise MeasurementFailure("protocol")
    return value


@dataclass(slots=True)
class Measurements:
    """Retain counters and independent latency strata for one workload."""

    latency: list[float] = field(default_factory=list)
    accepted: list[float] = field(default_factory=list)
    refused: list[float] = field(default_factory=list)
    failed: list[float] = field(default_factory=list)
    server_logs: list[float] = field(default_factory=list)
    server_hits: list[float] = field(default_factory=list)
    settled: list[float] = field(default_factory=list)
    phases: list[dict] = field(default_factory=list)
    outcomes: Counter = field(default_factory=Counter)
    policy_codes: Counter = field(default_factory=Counter)
    intervals: set[tuple[str, str, str | None, int]] = field(default_factory=set)
    verified_ranges: int = 0
    response_bytes: int = 0
    rows: int = 0

    def summary(self, case: Workload, anchor: datetime) -> dict:
        """Serialize safe declared factors and verified metadata only."""
        start = (anchor - timedelta(seconds=case.seconds)).isoformat()
        return asdict(case) | {
            "widget_scope": case.widget_scope,
            "declared_widget_domain_size": 2
            if case.widget_scope == "finite_symbols"
            else None,
            "http_latency": percentiles(self.latency),
            "accepted_latency": percentiles(self.accepted),
            "policy_refusal_latency": percentiles(self.refused),
            "failed_latency": percentiles(self.failed),
            "time_to_page": percentiles(self.accepted)
            if case.operation == "page"
            else None,
            "legacy_combined_latency": percentiles(self.accepted)
            if case.operation == "search"
            else None,
            "server_logs": percentiles(self.server_logs),
            "server_hits": percentiles(self.server_hits),
            "settled_cycle": percentiles(self.settled),
            "waves": self.phases,
            "outcomes": dict(sorted(self.outcomes.items())),
            "policy_codes": dict(sorted(self.policy_codes.items())),
            "requested_time_range": {"start": start, "end": anchor.isoformat()},
            "actual_time_range": {"start": start, "end": anchor.isoformat()}
            if self.verified_ranges
            else None,
            "verified_range_responses": self.verified_ranges,
            "interval_metadata_available": bool(self.intervals),
            "actual_time_intervals": [
                {
                    "requested_interval": requested,
                    "resolved_interval": resolved,
                    "resolution_reason": reason,
                    "bucket_count": count,
                }
                for requested, resolved, reason, count in sorted(
                    self.intervals,
                    key=lambda value: (value[0], value[1], str(value[2]), value[3]),
                )
            ],
            "response_bytes": self.response_bytes,
            "response_rows": self.rows,
        }


class MeasurementRunner:
    """Own finite calls, response bytes, concurrency and wall-clock budgets."""

    def __init__(
        self,
        client: httpx.AsyncClient,
        config: MeasurementConfig,
        source_id: str,
        *,
        fixed_time: bool,
    ) -> None:
        self.client = client
        self.config = config
        self.source_id = source_id
        self.anchor = (
            parse_anchor(config.anchor)
            if config.anchor
            else FIXED_ANCHOR
            if fixed_time
            else datetime.now(UTC).replace(microsecond=0)
        )
        self.calls = 0
        self.query_limits: dict[str, float | int] = {}

    async def run(self, metadata: dict) -> dict:
        """Execute staged waves and settle every started subscriber on expiration."""
        results: list[dict] = []
        started = perf_counter()
        before = after = None
        version = "unknown"
        bounded_timeout = False
        try:
            async with asyncio.timeout(self.config.max_seconds):
                version = await self._preflight()
                before = await self._metrics()
                for case in workloads(
                    self.config.profile, self.config.api_profile, self.config.faults
                ):
                    measurements = Measurements()
                    try:
                        await self._waves(case, measurements)
                    finally:
                        results.append(measurements.summary(case, self.anchor))
                after = await self._metrics()
        except TimeoutError:
            bounded_timeout = True
        return {
            "schema_version": 2,
            "metadata": metadata
            | {
                "backend_version": version,
                "query_limits": self.query_limits,
                "api_profile": self.config.api_profile,
                "absolute_anchor": self.anchor.isoformat(),
            },
            "config": asdict(self.config),
            "http_calls": self.calls,
            "elapsed_seconds": round(perf_counter() - started, 6),
            "bounded_timeout": bounded_timeout,
            "results": results,
            "upstream_metrics": metric_delta(before, after),
        }

    async def _waves(self, case: Workload, result: Measurements) -> None:
        for wave in range(self.config.waves):
            if wave and case.mode == "refresh":
                await asyncio.sleep(self.config.refresh_seconds)
            started = perf_counter()
            sample_count = len(result.latency)
            try:
                async with asyncio.TaskGroup() as group:
                    for index in range(case.concurrency):
                        group.create_task(self._sample(case, result, index))
            finally:
                elapsed = (perf_counter() - started) * 1000
                result.settled.append(elapsed)
                result.phases.append(
                    {
                        "phase": "first" if not wave else "repeat",
                        "settled_ms": round(elapsed, 3),
                        "samples": len(result.latency) - sample_count,
                    }
                )

    async def _preflight(self) -> str:
        status, body = await self._request("GET", "/api/v1/version")
        if status != 200:
            raise MeasurementFailure("preflight_http")
        version = _object(body).get("backend_version")
        if (
            not isinstance(version, str)
            or len(version) > 64
            or re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:[a-z0-9.+-]*)", version) is None
        ):
            raise MeasurementFailure("protocol")
        status, body = await self._request("GET", "/api/v1/sources")
        if status != 200:
            raise MeasurementFailure("preflight_http")
        payload = _object(body)
        sources = payload.get("sources", [])
        if not isinstance(sources, list) or not any(
            isinstance(source, dict) and source.get("id") == self.source_id
            for source in sources
        ):
            raise MeasurementFailure("source_unavailable")
        limits = payload.get("query_limits", {})
        if not isinstance(limits, dict):
            raise MeasurementFailure("protocol")
        self.query_limits = {
            name: value
            for name, value in limits.items()
            if name in _LIMITS
            and isinstance(value, (float, int))
            and not isinstance(value, bool)
            and 0 <= value <= 31_536_000
            and math.isfinite(value)
        }
        return version

    async def _metrics(self) -> dict[MetricKey, float] | None:
        try:
            status, body = await self._request("GET", "/metrics")
            return metric_snapshot(body.decode()) if status == 200 else None
        except MeasurementFailure, ValueError, UnicodeError:
            return None

    async def _request(
        self, method: str, path: str, payload: dict | None = None
    ) -> tuple[int, bytes]:
        if self.calls >= self.config.max_calls:
            raise MeasurementFailure("call_limit")
        self.calls += 1
        content = bytearray()
        try:
            async with asyncio.timeout(self.config.request_seconds):
                async with self.client.stream(method, path, json=payload) as response:
                    async for chunk in response.aiter_bytes():
                        if len(content) + len(chunk) > self.config.max_response_bytes:
                            raise MeasurementFailure("response_limit")
                        content.extend(chunk)
                    return response.status_code, bytes(content)
        except TimeoutError, httpx.TimeoutException:
            raise MeasurementFailure("timeout") from None
        except httpx.HTTPError:
            raise MeasurementFailure("transport") from None

    async def _sample(
        self, case: Workload, result: Measurements, index: int = 0
    ) -> None:
        started = perf_counter()
        outcome = "success"
        try:
            status, body = await self._request(
                "POST",
                case.endpoint,
                case.payload(self.source_id, anchor=self.anchor, key_index=index),
            )
            result.response_bytes += len(body)
            if status != 200:
                outcome = "http_5xx" if status >= 500 else "http_4xx"
            else:
                outcome = self._count_payload(case, _object(body), result)
        except MeasurementFailure as error:
            outcome = str(error)
        except ValueError, TypeError, KeyError, AttributeError:
            outcome = "protocol"
        except asyncio.CancelledError:
            outcome = "cancelled"
            raise
        finally:
            latency = (perf_counter() - started) * 1000
            result.outcomes[outcome] += 1
            result.latency.append(latency)
            target = (
                result.accepted
                if outcome == "success"
                else result.refused
                if outcome == "policy_refusal"
                else result.failed
            )
            target.append(latency)

    def _count_payload(
        self, case: Workload, payload: dict, result: Measurements
    ) -> str:
        actual = payload.get("resolved_time_range")
        if (
            not isinstance(actual, dict)
            or parse_anchor(actual.get("start"))
            != self.anchor - timedelta(seconds=case.seconds)
            or parse_anchor(actual.get("end")) != self.anchor
        ):
            return "protocol"
        result.verified_ranges += 1
        if case.operation in {"search", "page", "hits"}:
            self._timings(payload, result)
            if case.operation in {"search", "hits"} and not self._valid_hits(
                payload.get("hits")
            ):
                return "protocol"
            if case.operation == "hits":
                return "success"
            logs = payload.get("logs")
            if not isinstance(logs, list):
                return "protocol"
            result.rows += len(logs)
            return "partial" if payload.get("warnings") else "success"
        items = payload.get("results")
        if (
            not isinstance(items, list)
            or len(items) != 1
            or not isinstance(items[0], dict)
        ):
            return "protocol"
        item = items[0]
        if item.get("widget_id") != "measurement":
            return "protocol"
        if item.get("status") == "error":
            code = item.get("code")
            result.policy_codes[
                code if isinstance(code, str) and code in _POLICY_CODES else "unknown"
            ] += 1
            return (
                "policy_refusal"
                if case.expected_code and code == case.expected_code
                else "item_error"
            )
        if case.expected_code:
            return "unexpected_acceptance"
        rows = item.get("rows")
        if item.get("status") != "ready" or not isinstance(rows, list):
            return "protocol"
        if case.operation == "time_field" and (
            "time_intervals" in item or self.config.api_profile != "legacy"
        ):
            self._interval(item, case, result)
        result.rows += len(rows)
        return "truncated" if item.get("truncated") else "success"

    @staticmethod
    def _valid_hits(hits: object) -> bool:
        if not isinstance(hits, dict):
            return False
        total, timestamps, values = (
            hits.get("total"),
            hits.get("timestamps"),
            hits.get("values"),
        )
        if (
            not isinstance(total, int)
            or isinstance(total, bool)
            or total < 0
            or not isinstance(timestamps, list)
            or not isinstance(values, list)
            or len(timestamps) != len(values)
            or any(
                not isinstance(value, int) or isinstance(value, bool) or value < 0
                for value in values
            )
        ):
            return False
        try:
            for timestamp in timestamps:
                parse_anchor(timestamp)
        except ValueError, TypeError, OverflowError:
            return False
        return True

    @staticmethod
    def _timings(payload: dict, result: Measurements) -> None:
        timings = payload.get("timings_ms")
        if not isinstance(timings, dict):
            raise MeasurementFailure("protocol")
        for name in ("total", "logs", "hits"):
            value = timings.get(name)
            if not (
                isinstance(value, int)
                and not isinstance(value, bool)
                and 0 <= value <= 120000
            ):
                raise MeasurementFailure("protocol")
        result.server_logs.append(timings["logs"])
        result.server_hits.append(timings["hits"])

    @staticmethod
    def _interval(item: dict, case: Workload, result: Measurements) -> None:
        intervals = item.get("time_intervals")
        if (
            not isinstance(intervals, list)
            or len(intervals) != 1
            or not isinstance(intervals[0], dict)
        ):
            raise MeasurementFailure("protocol")
        interval = intervals[0]
        requested, resolved = (
            interval.get("requested_interval"),
            interval.get("resolved_interval"),
        )
        reason, count = interval.get("resolution_reason"), interval.get("bucket_count")
        if (
            interval.get("grouping_id") != "time"
            or requested != case.interval
            or not isinstance(resolved, str)
            or _INTERVAL.fullmatch(resolved) is None
            or reason not in {None, "auto", "bucket_budget"}
            or not isinstance(count, int)
            or isinstance(count, bool)
            or not 0 < count <= 31_536_000
        ):
            raise MeasurementFailure("protocol")
        result.intervals.add((requested, resolved, reason, count))
