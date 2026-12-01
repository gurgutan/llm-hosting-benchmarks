"""Define bounded synthetic workloads with explicit API and policy contours."""

import math
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from ipaddress import ip_address
from urllib.parse import urlsplit

FIXED_ANCHOR = datetime(2026, 10, 1, tzinfo=UTC)
_DURATIONS = ("15m", "1h", "6h", "24h", "96h")
_SECONDS = (900, 3600, 21600, 86400, 345600)
_SCOPES = {
    "broad": "*",
    "stream": '{container_service="api"}',
    "stream_id": "_stream_id:000000000000000000000000000000000000000000000001",
    "field": 'container_service:="api"',
    "phrase": '"synthetic request"',
    "negative": 'NOT level:="DEBUG"',
}
_FINITE = 'container_service:in("api","worker")'


@dataclass(frozen=True, slots=True)
class MeasurementConfig:
    """Bound the complete runner before any requests reach a source."""

    profile: str = "smoke"
    api_profile: str = "split"
    faults: bool = False
    anchor: str | None = None
    waves: int = 2
    max_calls: int = 2000
    max_seconds: float = 30
    request_seconds: float = 2
    max_response_bytes: int = 512 * 1024
    refresh_seconds: float = 0.02

    def __post_init__(self) -> None:
        if self.profile not in {"smoke", "matrix"} or self.api_profile not in {
            "split",
            "legacy",
        }:
            raise ValueError("unknown measurement profile")
        if not isinstance(self.faults, bool):
            raise TypeError("faults must be boolean")
        for value, lower, upper in (
            (self.waves, 1, 5),
            (self.max_calls, 1, 5000),
            (self.max_response_bytes, 1024, 2 * 1024 * 1024),
        ):
            if (
                isinstance(value, bool)
                or not isinstance(value, int)
                or not lower <= value <= upper
            ):
                raise ValueError("measurement integer limit is invalid")
        for value, lower, upper in (
            (self.max_seconds, 0.01, 120),
            (self.request_seconds, 0.01, 10),
            (self.refresh_seconds, 0, 1),
        ):
            if (
                isinstance(value, bool)
                or not isinstance(value, (int, float))
                or not lower <= value <= upper
                or not math.isfinite(value)
            ):
                raise ValueError("measurement time limit is invalid")
        if self.anchor is not None:
            try:
                parse_anchor(self.anchor) - timedelta(seconds=_SECONDS[-1])
            except OverflowError:
                raise ValueError(
                    "measurement anchor cannot represent every range"
                ) from None
        calls = (
            sum(
                case.concurrency
                for case in workloads(self.profile, self.api_profile, self.faults)
            )
            * self.waves
        )
        if calls + 4 > self.max_calls:
            raise ValueError("workload exceeds the configured HTTP call budget")


@dataclass(frozen=True, slots=True)
class Workload:
    """Identify safe factors without retaining request expressions or identities."""

    operation: str
    scope: str
    duration: str
    seconds: int
    mode: str
    concurrency: int
    page: int = 1
    interval: str = "1s"
    expected_code: str | None = None
    key_mode: str = "duplicate"
    fault: str = "none"
    unproved_scope: bool = False

    def __post_init__(self) -> None:
        if (
            isinstance(self.concurrency, bool)
            or not isinstance(self.concurrency, int)
            or not 1 <= self.concurrency <= 20
        ):
            raise ValueError("workload concurrency must be between 1 and 20")

    @property
    def endpoint(self) -> str:
        """Select an existing read-only route for the declared operation."""
        return {
            "page": "/api/v1/search/page",
            "hits": "/api/v1/search/hits",
            "search": "/api/v1/search",
        }.get(self.operation, "/api/v1/search/aggregate")

    @property
    def widget_scope(self) -> str | None:
        """Describe declared finite symbols without publishing their field or values."""
        if self.operation not in {"field", "time_field", "cardinality", "percentile"}:
            return None
        return (
            "unproved"
            if self.unproved_scope
            else "finite_symbols"
        )

    def payload(self, source_id: str, *, anchor: datetime, key_index: int = 0) -> dict:
        """Compose built-in filters over one run-owned absolute anchor."""
        query = _SCOPES[self.scope]
        if self.key_mode == "distinct":
            query = f'({query}) AND (_msg:="measurement key {key_index}")'
        if self.fault != "none":
            query = f'({query}) AND (_msg:="measurement {self.fault}")'
        payload = {
            "query": query,
            "source_id": source_id,
            "time_range": {
                "type": "absolute",
                "start": (anchor - timedelta(seconds=self.seconds)).isoformat(),
                "end": anchor.isoformat(),
            },
        }
        if self.operation in {"page", "search"}:
            return payload | {
                "limit": 20,
                "offset": (self.page - 1) * 20,
                "sort_field": "_time",
                "sort_direction": "descending",
            }
        if self.operation == "hits":
            return payload
        return payload | {"widgets": [self._widget()]}

    def _widget(self) -> dict:
        groupings = []
        if self.operation == "time_field":
            groupings.append(
                {
                    "id": "time",
                    "kind": "time",
                    "field_name": "_time",
                    "interval": self.interval,
                }
            )
        if self.operation in {"field", "time_field"}:
            groupings.append(
                {"id": "service", "kind": "field", "field_name": "container_service"}
            )
        aggregator = (
            self.operation
            if self.operation in {"percentile", "cardinality"}
            else "count"
        )
        metric = {
            "id": "value",
            "aggregator": aggregator,
            "field_name": "elapsed_ms"
            if aggregator == "percentile"
            else "container_service"
            if aggregator == "cardinality"
            else None,
            "percentile": 0.95 if aggregator == "percentile" else None,
        }
        return {
            "widget_id": "measurement",
            "filter_clause": _FINITE if self.widget_scope == "finite_symbols" else "",
            "data": {
                "groupings": groupings,
                "metrics": [metric],
                "sort": [],
                "row_limit": 20,
            },
        }


def workloads(
    profile: str, api_profile: str = "split", faults: bool = False
) -> tuple[Workload, ...]:
    """Cover accepted factors, policy refusals, and optional distinct-key faults."""
    page = "page" if api_profile == "split" else "search"
    if profile == "smoke":
        cases = [
            Workload(page, "broad", "15m", 900, "manual", 1),
            Workload(page, "stream", "1h", 3600, "refresh", 5, 10),
            Workload(page, "field", "6h", 21600, "manual", 20, 100),
            Workload("count", "broad", "24h", 86400, "manual", 5),
            Workload("percentile", "broad", "1h", 3600, "refresh", 5),
            Workload("cardinality", "stream_id", "1h", 3600, "manual", 5),
            Workload("field", "field", "15m", 900, "refresh", 5),
            Workload(
                "time_field",
                "stream",
                "24h",
                86400,
                "manual",
                20,
                interval="1d" if api_profile == "legacy" else "1s",
            ),
        ]
        if api_profile == "split":
            cases.insert(3, Workload("hits", "broad", "24h", 86400, "manual", 5))
    else:
        operations = (
            page,
            *(["hits"] if api_profile == "split" else []),
            "count",
            "percentile",
            "cardinality",
            "field",
            "time_field",
        )
        cases = [
            Workload(
                operation,
                tuple(_SCOPES)[(index + duration_index) % len(_SCOPES)],
                duration,
                seconds,
                "manual" if (index + duration_index) % 2 else "refresh",
                concurrency,
                (1, 10, 100)[duration_index % 3],
                "1d"
                if api_profile == "legacy" and operation == "time_field"
                else "auto"
                if duration_index % 2 == 0
                else "1s",
                expected_code="AGGREGATION_HEAVY_RANGE_EXCEEDED"
                if api_profile == "split"
                and operation in {"percentile", "cardinality"}
                and seconds > 3600
                else None,
            )
            for index, operation in enumerate(operations)
            for duration_index, (duration, seconds) in enumerate(
                zip(_DURATIONS, _SECONDS, strict=True)
            )
            if api_profile == "split"
            or operation not in {"percentile", "cardinality"}
            or seconds <= 3600
            for concurrency in (1, 5, 20)
        ]
    if api_profile == "split":
        cases.extend(
            [
                Workload(
                    "field",
                    "broad",
                    "15m",
                    900,
                    "manual",
                    1,
                    unproved_scope=True,
                ),
                Workload(
                    "cardinality",
                    "broad",
                    "1h",
                    3600,
                    "manual",
                    1,
                    expected_code="AGGREGATION_CARDINALITY_SCOPE_REQUIRED",
                    unproved_scope=True,
                ),
            ]
        )
        if profile == "smoke":
            cases.append(
                Workload(
                    "percentile",
                    "broad",
                    "96h",
                    345600,
                    "manual",
                    1,
                    expected_code="AGGREGATION_HEAVY_RANGE_EXCEEDED",
                )
            )
    if faults:
        cases.extend(
            [
                Workload(
                    page,
                    "broad",
                    "15m",
                    900,
                    "manual",
                    20,
                    key_mode="distinct",
                    fault="slow",
                ),
                Workload(page, "broad", "15m", 900, "manual", 20, fault="slow"),
                Workload(page, "broad", "15m", 900, "manual", 1, fault="overload"),
            ]
        )
    return tuple(cases)


def parse_anchor(value: str) -> datetime:
    """Accept a bounded timezone-aware timestamp, never an implicit local time."""
    if not isinstance(value, str) or len(value) > 40:
        raise ValueError("measurement anchor is invalid")
    parsed = datetime.fromisoformat(value)
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        raise ValueError("measurement anchor must include timezone")
    try:
        return parsed.astimezone(UTC)
    except OverflowError:
        raise ValueError("measurement anchor is invalid") from None


def validate_loopback_url(value: str) -> str:
    """Reject credentials, proxies and remote destinations before network use."""
    try:
        parsed = urlsplit(value)
        local = ip_address(parsed.hostname or "").is_loopback
        valid_port = parsed.port is None or 0 < parsed.port <= 65535
    except ValueError:
        raise ValueError("measurement URL must use a literal loopback IP") from None
    if (
        not local
        or not valid_port
        or parsed.scheme not in {"http", "https"}
        or parsed.username is not None
        or parsed.password is not None
        or parsed.path not in {"", "/"}
        or parsed.query
        or parsed.fragment
    ):
        raise ValueError("measurement URL must be a credential-free loopback origin")
    return value.rstrip("/")


def percentiles(values: list[float]) -> dict[str, float | int | None]:
    """Report nearest-rank percentiles with sample counts and explicit units."""
    ordered = sorted(values)
    return {"samples": len(ordered)} | {
        f"p{percent}_ms": round(ordered[math.ceil(len(ordered) * percent / 100) - 1], 3)
        if ordered
        else None
        for percent in (50, 95, 99)
    }
