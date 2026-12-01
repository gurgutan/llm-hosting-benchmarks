"""Extract only bounded numeric telemetry from process-local metrics."""

import math

from prometheus_client.parser import text_string_to_metric_families

_KINDS = {"query", "hits", "fields", "field_values", "aggregate", "streams", "unknown"}
_STATUSES = {
    "success",
    "cancelled",
    "deadline",
    "queue_full",
    "upstream_queue_full",
    "deadline_queue",
    "heavy_capacity",
    "aggregation_busy",
    "aggregation_capacity_unavailable",
    "internal_error",
    "upstream_timeout",
    "upstream_connection_error",
    "upstream_protocol_error",
    "upstream_response_too_large",
    "invalid_query",
    "upstream_auth_error",
    "upstream_overloaded",
    "upstream_unavailable",
    "upstream_error",
    "query_range_invalid",
    "query_range_exceeded",
    "unknown",
}
_OUTCOMES = {
    "acquired",
    "queue_full",
    "deadline",
    "cancelled",
    "disabled",
    "heavy_capacity",
    "unknown",
}
_COUNTERS = {
    "vui_upstream_requests_total",
    "vui_upstream_cancellations_total",
    "vui_parsed_logs_total",
    "vui_parsed_bytes_total",
}
_HISTOGRAMS = {
    "vui_upstream_request_duration_seconds",
    "vui_upstream_queue_wait_seconds",
    "vui_upstream_operation_duration_seconds",
}
_GAUGES = {"vui_upstream_in_flight", "vui_upstream_queued"}
_NAMES = (
    _COUNTERS
    | _GAUGES
    | {
        name + suffix
        for name in _HISTOGRAMS
        for suffix in ("_count", "_sum", "_bucket")
    }
)
type MetricKey = tuple[str, tuple[tuple[str, str], ...]]


def metric_snapshot(content: str) -> dict[MetricKey, float]:
    """Drop arbitrary labels and values before any result serialization."""
    result = {}
    for family in text_string_to_metric_families(content):
        for sample in family.samples:
            if sample.name not in _NAMES or not math.isfinite(sample.value):
                continue
            labels = sample.labels
            if set(labels) - {"kind", "status", "outcome", "le"}:
                continue
            if labels.get("kind", "unknown") not in _KINDS:
                continue
            if labels.get("status", "unknown") not in _STATUSES:
                continue
            if labels.get("outcome", "unknown") not in _OUTCOMES:
                continue
            if "le" in labels and labels["le"] not in {
                "0.005",
                "0.01",
                "0.025",
                "0.05",
                "0.075",
                "0.1",
                "0.25",
                "0.5",
                "0.75",
                "1.0",
                "2.5",
                "5.0",
                "7.5",
                "10.0",
                "+Inf",
            }:
                continue
            result[(sample.name, tuple(sorted(labels.items())))] = sample.value
    return result


def metric_delta(
    before: dict[MetricKey, float] | None, after: dict[MetricKey, float] | None
) -> dict:
    """Expose numeric deltas, marking unavailable or discontinuous snapshots."""
    if before is None or after is None:
        return {
            "available": False,
            "deltas": [],
            "final_gauges": [],
            "counter_reset": None,
        }
    values, gauges = [], []
    reset = any(
        name not in _GAUGES and value > 0 and (name, labels) not in after
        for (name, labels), value in before.items()
    )
    for (name, labels), value in sorted(after.items()):
        if name in _GAUGES:
            gauges.append({"metric": name, "labels": dict(labels), "value": value})
            continue
        delta = value - before.get((name, labels), 0)
        if delta < 0:
            reset = True
            continue
        if delta:
            values.append(
                {"metric": name, "labels": dict(labels), "value": round(delta, 6)}
            )
    return {
        "available": True,
        "deltas": values,
        "final_gauges": gauges,
        "counter_reset": reset,
    }
