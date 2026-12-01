"""Expose bounded metrics for the prototype runtime."""

from time import perf_counter

from prometheus_client import (
    CONTENT_TYPE_LATEST,
    CollectorRegistry,
    Counter,
    Gauge,
    Histogram,
)
from prometheus_client.exposition import generate_latest

REGISTRY = CollectorRegistry()
HTTP_REQUESTS = Counter(
    "vui_http_requests_total",
    "HTTP requests handled by the prototype.",
    ("method", "path", "status"),
    registry=REGISTRY,
)
HTTP_DURATION = Histogram(
    "vui_http_request_duration_seconds",
    "HTTP request duration in seconds.",
    ("method", "path"),
    registry=REGISTRY,
)
UPSTREAM_REQUESTS = Counter(
    "vui_upstream_requests_total",
    "VictoriaLogs requests by bounded operation and outcome.",
    ("kind", "status"),
    registry=REGISTRY,
)
UPSTREAM_DURATION = Histogram(
    "vui_upstream_request_duration_seconds",
    "VictoriaLogs operation duration in seconds.",
    ("kind",),
    registry=REGISTRY,
)
UPSTREAM_QUEUE_WAIT = Histogram(
    "vui_upstream_queue_wait_seconds",
    "VictoriaLogs admission wait, including rejected and cancelled waits.",
    ("kind", "outcome"),
    registry=REGISTRY,
)
UPSTREAM_OPERATION_DURATION = Histogram(
    "vui_upstream_operation_duration_seconds",
    "VictoriaLogs operation duration including admission wait.",
    ("kind", "status"),
    registry=REGISTRY,
)
UPSTREAM_IN_FLIGHT = Gauge(
    "vui_upstream_in_flight",
    "VictoriaLogs operations currently running.",
    ("kind",),
    registry=REGISTRY,
)
UPSTREAM_QUEUED = Gauge(
    "vui_upstream_queued",
    "VictoriaLogs operations waiting for capacity.",
    registry=REGISTRY,
)
UPSTREAM_CANCELLATIONS = Counter(
    "vui_upstream_cancellations_total",
    "Cancelled VictoriaLogs operations.",
    ("kind",),
    registry=REGISTRY,
)
PARSED_LOGS = Counter(
    "vui_parsed_logs_total",
    "Response items parsed from VictoriaLogs, including aggregate rows.",
    ("kind",),
    registry=REGISTRY,
)
PARSED_BYTES = Counter(
    "vui_parsed_bytes_total",
    "Response bytes parsed from VictoriaLogs.",
    ("kind",),
    registry=REGISTRY,
)

_KINDS = frozenset({"query", "hits", "fields", "field_values", "aggregate", "streams"})
_STATUSES = frozenset(
    {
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
    }
)
_QUEUE_OUTCOMES = frozenset(
    {"acquired", "queue_full", "heavy_capacity", "deadline", "cancelled", "disabled"}
)


def _kind(kind: str) -> str:
    return kind if kind in _KINDS else "unknown"


def _status(status: str) -> str:
    return status if status in _STATUSES else "unknown"


def observe_http(method: str, path: str, status: int, started: float) -> None:
    """Record one HTTP request using bounded route labels."""
    bounded_method = (
        method
        if method in {"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"}
        else "unknown"
    )
    bounded_status = str(status) if 100 <= status <= 599 else "unknown"
    HTTP_REQUESTS.labels(method=bounded_method, path=path, status=bounded_status).inc()
    HTTP_DURATION.labels(method=bounded_method, path=path).observe(
        perf_counter() - started
    )


def render_metrics() -> tuple[bytes, str]:
    """Render the process-local Prometheus exposition."""
    return generate_latest(REGISTRY), CONTENT_TYPE_LATEST


def start_upstream(kind: str) -> float:
    """Mark one bounded VictoriaLogs operation as active."""
    UPSTREAM_IN_FLIGHT.labels(kind=_kind(kind)).inc()
    return perf_counter()


def finish_upstream(kind: str, status: str, started: float) -> None:
    """Record the outcome and duration of one VictoriaLogs operation."""
    UPSTREAM_IN_FLIGHT.labels(kind=_kind(kind)).dec()
    UPSTREAM_REQUESTS.labels(kind=_kind(kind), status=_status(status)).inc()
    UPSTREAM_DURATION.labels(kind=_kind(kind)).observe(perf_counter() - started)


def observe_queue_wait(kind: str, outcome: str, started: float) -> None:
    """Record admission duration with a finite set of outcomes."""
    bounded = outcome if outcome in _QUEUE_OUTCOMES else "unknown"
    UPSTREAM_QUEUE_WAIT.labels(kind=_kind(kind), outcome=bounded).observe(
        max(0, perf_counter() - started)
    )


def observe_operation(kind: str, status: str, started: float) -> None:
    """Record one completed operation including queue wait and early rejection."""
    UPSTREAM_OPERATION_DURATION.labels(
        kind=_kind(kind), status=_status(status)
    ).observe(max(0, perf_counter() - started))


def observe_cancellation(kind: str) -> None:
    """Count a cancelled VictoriaLogs operation."""
    UPSTREAM_CANCELLATIONS.labels(kind=_kind(kind)).inc()


def observe_rejected(kind: str, status: str) -> None:
    """Count an upstream operation rejected before execution."""
    UPSTREAM_REQUESTS.labels(kind=_kind(kind), status=_status(status)).inc()


def observe_parsed(kind: str, item_count: int, byte_count: int) -> None:
    """Count parsed response items and bytes without their contents."""
    PARSED_LOGS.labels(kind=_kind(kind)).inc(item_count)
    PARSED_BYTES.labels(kind=_kind(kind)).inc(byte_count)


def adjust_queue(amount: int) -> None:
    """Adjust the process-local VictoriaLogs queue gauge."""
    UPSTREAM_QUEUED.inc(amount)
