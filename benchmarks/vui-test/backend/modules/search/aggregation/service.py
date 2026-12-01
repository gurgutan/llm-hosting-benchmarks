"""Normalize aggregate rows returned by VictoriaLogs."""

import math

from modules.core.types import JsonScalar
from modules.search.aggregation.compiler import CompiledAggregation
from modules.search.aggregation.contracts import (
    AggregationError,
    AggregationReady,
    AggregationResult,
    AggregationRow,
)
from modules.search.errors import SearchError


def normalize_ready(
    widget_id: str,
    compiled: CompiledAggregation,
    rows: list[dict[str, JsonScalar]],
) -> AggregationReady:
    """Normalize one ready aggregate result for public transport."""
    truncated = compiled.row_limit is not None and len(rows) > compiled.row_limit
    visible_rows = rows[: compiled.row_limit]
    return AggregationReady(
        widget_id=widget_id,
        status="ready",
        rows=tuple(
            AggregationRow(values=_normalize_row(compiled, row)) for row in visible_rows
        ),
        truncated=truncated,
        total_groups=len(rows),
        time_intervals=compiled.time_intervals,
    )


def normalize_error(
    widget_id: str,
    error: SearchError,
) -> AggregationError:
    """Normalize one item-level aggregate error."""
    return AggregationError(
        widget_id=widget_id,
        status="error",
        code=error.code,
        message=str(error),
        retryable=error.retryable,
    )


def as_result(
    widget_id: str,
    compiled: CompiledAggregation,
    value: list[dict[str, JsonScalar]] | SearchError,
) -> AggregationResult:
    """Map one aggregate execution outcome to the public union."""
    if isinstance(value, SearchError):
        return normalize_error(widget_id, value)
    return normalize_ready(widget_id, compiled, value)


def timeout_result(widget_id: str) -> AggregationError:
    """Return the stable timeout result for one unresolved widget."""
    return AggregationError(
        widget_id=widget_id,
        status="error",
        code="AGGREGATION_TIMEOUT",
        message="Aggregation exceeded the overall batch timeout",
        retryable=True,
    )


def _normalize_row(
    compiled: CompiledAggregation,
    row: dict[str, JsonScalar],
) -> dict[str, JsonScalar]:
    values: dict[str, JsonScalar] = {}
    for key, source_name in compiled.grouping_sources:
        values[key] = row.get(source_name)
    for key, alias in compiled.metric_aliases:
        values[key] = _normalize_metric_value(row.get(alias))
    return values


def _normalize_metric_value(value: JsonScalar) -> JsonScalar:
    if value is None:
        return None
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        if isinstance(value, float) and not math.isfinite(value):
            return None
        return value
    if not isinstance(value, str):
        return None
    stripped = value.strip()
    if not stripped:
        return None
    try:
        parsed = float(stripped)
    except ValueError:
        return None
    if not math.isfinite(parsed):
        return None
    integer = parsed.is_integer()
    return int(parsed) if integer else parsed
