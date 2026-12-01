"""Enforce aggregate request, result and metric-specific budgets."""

from dataclasses import dataclass, replace
from datetime import datetime
from decimal import Decimal, InvalidOperation

from modules.core.types import JsonScalar
from modules.search.aggregation.compiler import DEFAULT_MAX_GROUPS, CompiledAggregation
from modules.search.aggregation.contracts import AggregationRequest
from modules.search.aggregation.filters import normalize_aggregation_filter
from modules.search.aggregation.scope import intersect_scopes, require_composable_filter
from modules.search.errors import SearchError, SearchValidationError

_HEAVY_METRICS = {"percentile", "cardinality"}


@dataclass(frozen=True, slots=True)
class AggregationBudgets:
    """Hold finite process-owned aggregation limits."""

    max_series: int = 100
    max_groups: int = DEFAULT_MAX_GROUPS
    heavy_max_range_seconds: int = 3600
    heavy_max_concurrent: int = 1
    heavy_max_queued: int = 4

    def __post_init__(self) -> None:
        for value in self.public_limits().values():
            if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
                raise ValueError("aggregation budgets must be positive integers")

    def public_limits(self) -> dict[str, int]:
        """Expose authoritative technical limits without source information."""
        return {
            "aggregate_max_series": self.max_series,
            "aggregate_max_groups": self.max_groups,
            "heavy_aggregate_max_range_seconds": self.heavy_max_range_seconds,
            "heavy_aggregate_max_concurrent": self.heavy_max_concurrent,
            "heavy_aggregate_max_queued": self.heavy_max_queued,
        }


def bind_budgets(
    compiled: CompiledAggregation,
    query: str,
    request: AggregationRequest,
    start: datetime,
    end: datetime,
    budgets: AggregationBudgets,
) -> CompiledAggregation:
    """Check request limits and attach budgets for the observed result."""
    query = normalize_aggregation_filter(query)
    filter_clause = normalize_aggregation_filter(request.filter_clause)
    require_composable_filter(query)
    require_composable_filter(filter_clause)
    range_seconds = (end - start).total_seconds()
    heavy = any(metric.aggregator in _HEAVY_METRICS for metric in request.data.metrics)
    if heavy and range_seconds > budgets.heavy_max_range_seconds:
        raise SearchValidationError(
            "AGGREGATION_HEAVY_RANGE_EXCEEDED",
            "Percentile/cardinality range exceeds the heavy aggregation budget. "
            "Narrow the time range.",
        )
    domains = intersect_scopes(query, filter_clause)
    field_names = {
        group.field_name for group in request.data.groupings if group.kind == "field"
    }
    if compiled.row_limit is not None and compiled.row_limit > budgets.max_groups:
        raise SearchValidationError(
            "AGGREGATION_ROW_LIMIT_EXCEEDED",
            f"Requested row limit exceeds {budgets.max_groups}. Reduce the row limit.",
        )
    return replace(
        compiled,
        heavy=heavy,
        max_groups=budgets.max_groups,
        max_series=budgets.max_series
        if compiled.time_intervals and field_names
        else None,
        series_fields=tuple(sorted(field_names)),
        field_domains=tuple(
            (name, domains[name]) for name in sorted(field_names & domains.keys())
        ),
        cardinality_bounds=_cardinality_bounds(
            request, compiled, field_names, domains, budgets.max_groups
        ),
    )


def validate_budgeted_rows(
    compiled: CompiledAggregation,
    rows: list[dict[str, JsonScalar]],
) -> None:
    """Reject an upstream contract violation without publishing partial data."""
    if compiled.max_groups is not None and len(rows) > compiled.max_groups:
        raise SearchError(
            "AGGREGATION_GROUPS_EXCEEDED",
            f"Aggregation exceeds the limit of {compiled.max_groups} groups. "
            "Narrow the filter or time range.",
        )
    if compiled.max_series is not None:
        series = {
            tuple(
                "" if row.get(field) is None else row[field]
                for field in compiled.series_fields
            )
            for row in rows
        }
        if len(series) > compiled.max_series:
            raise SearchError(
                "AGGREGATION_SERIES_EXCEEDED",
                f"Aggregation exceeds the limit of {compiled.max_series} series. Narrow the selection.",
            )
    for row in rows:
        for field, domain in compiled.field_domains:
            value = row.get(field, "")
            if value is None:
                value = ""
            if not isinstance(value, str) or value not in domain:
                raise SearchError(
                    "AGGREGATION_SCOPE_VIOLATION",
                    "Aggregation returned a category outside the explicit field "
                    "scope. No partial result is available.",
                )
        for alias, maximum in compiled.cardinality_bounds:
            if not _valid_cardinality(row.get(alias), maximum):
                raise SearchError(
                    "AGGREGATION_CARDINALITY_EXCEEDED",
                    "Cardinality result violates the explicit metric field scope. "
                    "No partial result is available.",
                )


def _valid_cardinality(value: JsonScalar, maximum: int) -> bool:
    if not isinstance(value, (str, int, float)) or isinstance(value, bool):
        return False
    try:
        count = Decimal(value)
    except InvalidOperation, ValueError, OverflowError:
        return False
    return (
        count.is_finite()
        and 0 <= count <= maximum
        and count == count.to_integral_value()
    )


def _cardinality_bounds(
    request: AggregationRequest,
    compiled: CompiledAggregation,
    group_fields: set[str],
    domains: dict[str, frozenset[str]],
    maximum: int,
) -> tuple[tuple[str, int], ...]:
    bounds: list[tuple[str, int]] = []
    for index, metric in enumerate(request.data.metrics):
        if metric.aggregator != "cardinality":
            continue
        alias = compiled.metric_aliases[index][1]
        if metric.field_name in group_fields:
            bounds.append((alias, 1))
            continue
        values = domains.get(metric.field_name or "")
        if values is None:
            raise SearchValidationError(
                "AGGREGATION_CARDINALITY_SCOPE_REQUIRED",
                "Exact cardinality requires a finite literal LogsQL scope for "
                "the metric field. Use symbolic, empty or JSON-array values; "
                "numeric/IP/time and wildcard fields are unsupported.",
            )
        count = len(values - {""})
        if count > maximum:
            raise SearchValidationError(
                "AGGREGATION_CARDINALITY_EXCEEDED",
                "Declared cardinality values exceed the technical group budget. "
                "Narrow the metric field filter.",
            )
        bounds.append((alias, count))
    return tuple(bounds)
