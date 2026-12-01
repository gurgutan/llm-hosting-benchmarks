"""Resolve time buckets against the full executed range and UTC budget."""

import math
import re
from datetime import UTC, datetime

from modules.search.aggregation.contracts import GroupingSpec, TimeIntervalResolution
from modules.search.contracts import ResolvedTimeRange
from modules.search.errors import SearchValidationError

DEFAULT_MAX_BUCKETS = 1000
_MICROSECONDS = 1_000_000
_DAY_SECONDS = 86400
# VictoriaLogs duration overflow saturates and can become a one-nanosecond bucket.
_MAX_INTERVAL_SECONDS = (2**63 - 1) // 1_000_000_000
_EPOCH = datetime(1970, 1, 1, tzinfo=UTC)
_UNIT_SECONDS = {"s": 1, "m": 60, "h": 3600, "d": _DAY_SECONDS}

STEPS = (
    (1, "1s"),
    (2, "2s"),
    (5, "5s"),
    (10, "10s"),
    (15, "15s"),
    (30, "30s"),
    (60, "1m"),
    (120, "2m"),
    (300, "5m"),
    (600, "10m"),
    (900, "15m"),
    (1800, "30m"),
    (3600, "1h"),
    (7200, "2h"),
    (10800, "3h"),
    (21600, "6h"),
    (43200, "12h"),
    (86400, "1d"),
)


def resolve_interval(interval: str, range_seconds: float | None) -> str:
    """Select a round step for about one hundred buckets or retain a fixed step."""
    if interval != "auto":
        if not re.fullmatch(r"[1-9]\d*[smhd]", interval):
            raise SearchValidationError(
                "INVALID_AGGREGATION", "Invalid time bucket interval"
            )
        return interval
    if range_seconds is None or not math.isfinite(range_seconds) or range_seconds <= 0:
        raise SearchValidationError(
            "INVALID_AGGREGATION", "Auto interval requires a resolved time range"
        )
    minimum = range_seconds / 100
    for seconds, label in STEPS:
        if seconds >= minimum:
            return label
    return f"{math.ceil(minimum / 86400)}d"


def validate_bucket_budget(max_buckets: int) -> None:
    """Require a finite positive integer budget at the service boundary."""
    if (
        isinstance(max_buckets, bool)
        or not isinstance(max_buckets, int)
        or max_buckets <= 0
    ):
        raise ValueError("max_aggregation_buckets must be a positive integer")


def resolve_grouping_interval(
    grouping: GroupingSpec,
    time_range: ResolvedTimeRange | None,
    max_buckets: int,
) -> TimeIntervalResolution:
    """Coarsen a time step until every intersecting UTC bucket fits the budget."""
    validate_bucket_budget(max_buckets)
    if time_range is None or grouping.interval is None:
        raise SearchValidationError(
            "INVALID_AGGREGATION", "Time grouping requires a resolved time range"
        )
    start_us = _epoch_microseconds(time_range.start)
    end_us = _epoch_microseconds(time_range.end)
    if start_us >= end_us:
        raise SearchValidationError(
            "INVALID_AGGREGATION", "Time grouping requires an increasing time range"
        )
    requested = grouping.interval
    initial = resolve_interval(requested, (end_us - start_us) / _MICROSECONDS)
    resolved = _bounded_interval(initial, start_us, end_us, max_buckets)
    return TimeIntervalResolution(
        grouping_id=grouping.id,
        requested_interval=requested,
        resolved_interval=resolved,
        resolution_reason="bucket_budget"
        if resolved != initial
        else ("auto" if requested == "auto" else None),
        bucket_count=_bucket_count(start_us, end_us, _interval_seconds(resolved)),
    )


def _bounded_interval(initial: str, start_us: int, end_us: int, maximum: int) -> str:
    seconds = _interval_seconds(initial)
    if _bucket_count(start_us, end_us, seconds) <= maximum:
        return initial
    if maximum == 1 and start_us < 0 < end_us:
        raise SearchValidationError(
            "AGGREGATION_BUCKET_BUDGET_EXCEEDED",
            "A range crossing Unix epoch needs at least two UTC buckets; "
            "increase the bucket budget or narrow the time range",
        )
    for candidate, label in STEPS:
        if (
            candidate > seconds
            and _bucket_count(start_us, end_us, candidate) <= maximum
        ):
            return label
    days = max(1, -(-seconds // _DAY_SECONDS))
    maximum_days = _MAX_INTERVAL_SECONDS // _DAY_SECONDS
    # Bound doubling by the upstream representation, including distant UTC dates.
    while days <= maximum_days:
        if _bucket_count(start_us, end_us, days * _DAY_SECONDS) <= maximum:
            return f"{days}d"
        if days == maximum_days:
            break
        days = min(days * 2, maximum_days)
    if _bucket_count(start_us, end_us, _MAX_INTERVAL_SECONDS) <= maximum:
        return f"{_MAX_INTERVAL_SECONDS}s"
    raise SearchValidationError(
        "AGGREGATION_BUCKET_BUDGET_EXCEEDED",
        "The UTC bucket budget cannot be satisfied by a supported time interval; "
        "increase the bucket budget or narrow the time range",
    )


def _bucket_count(start_us: int, end_us: int, seconds: int) -> int:
    step_us = seconds * _MICROSECONDS
    return -(-end_us // step_us) - start_us // step_us


def _epoch_microseconds(value: datetime) -> int:
    if value.tzinfo is None or value.utcoffset() is None:
        raise SearchValidationError(
            "INVALID_AGGREGATION", "Time grouping requires timezone-aware boundaries"
        )
    try:
        delta = value.astimezone(UTC) - _EPOCH
    except (OverflowError, ValueError) as error:
        raise SearchValidationError(
            "INVALID_AGGREGATION",
            "Time grouping boundaries cannot be represented in UTC",
        ) from error
    return (
        delta.days * _DAY_SECONDS + delta.seconds
    ) * _MICROSECONDS + delta.microseconds


def _interval_seconds(interval: str) -> int:
    try:
        seconds = int(interval[:-1]) * _UNIT_SECONDS[interval[-1]]
    except (ValueError, KeyError) as error:
        raise SearchValidationError(
            "INVALID_AGGREGATION", "Invalid time bucket interval"
        ) from error
    if not 0 < seconds <= _MAX_INTERVAL_SECONDS:
        raise SearchValidationError(
            "INVALID_AGGREGATION",
            "Time bucket interval exceeds the upstream duration limit",
        )
    nanoseconds = seconds * 1_000_000_000
    if int(float(nanoseconds)) != nanoseconds:
        raise SearchValidationError(
            "INVALID_AGGREGATION",
            "Time bucket interval cannot be represented exactly by upstream",
        )
    return seconds
