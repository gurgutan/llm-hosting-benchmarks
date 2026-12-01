"""Validate absolute query intervals at service and transport boundaries."""

from __future__ import annotations

import math
from datetime import datetime


class TimeRangeValidationError(ValueError):
    """Describe a stable query-range validation failure."""

    def __init__(self, code: str, message: str) -> None:
        self.code = code
        super().__init__(message)


def validate_time_range(
    start: datetime,
    end: datetime,
    max_range_seconds: float,
) -> float:
    """Validate an aware, finite, positive interval against an inclusive limit."""
    if not _is_aware(start) or not _is_aware(end):
        raise TimeRangeValidationError(
            "QUERY_RANGE_INVALID",
            "Query time range must use timezone-aware start and end values",
        )
    if not math.isfinite(max_range_seconds) or max_range_seconds <= 0:
        raise ValueError("max_range_seconds must be positive and finite")
    try:
        duration_seconds = (end - start).total_seconds()
    except (OverflowError, ValueError, TypeError) as error:
        raise TimeRangeValidationError(
            "QUERY_RANGE_INVALID", "Query time range is invalid"
        ) from error
    if not math.isfinite(duration_seconds) or duration_seconds <= 0:
        raise TimeRangeValidationError(
            "QUERY_RANGE_INVALID",
            "Query time range must have start before end",
        )
    if duration_seconds > max_range_seconds:
        raise TimeRangeValidationError(
            "QUERY_RANGE_EXCEEDED",
            "Query time range exceeds the configured maximum of "
            f"{_format_seconds(max_range_seconds)} seconds",
        )
    return duration_seconds


def _is_aware(value: object) -> bool:
    """Return whether a datetime carries a usable UTC offset."""
    if not isinstance(value, datetime) or value.tzinfo is None:
        return False
    try:
        return value.utcoffset() is not None
    except OverflowError, TypeError, ValueError:
        return False


def _format_seconds(value: float) -> str:
    """Format a configured limit without an unnecessary decimal suffix."""
    return str(int(value)) if value.is_integer() else f"{value:g}"
