"""Compile the supported aggregation subset to bounded LogsQL."""

import json
import math
from dataclasses import dataclass

from modules.search.aggregation.contracts import (
    AggregationRequest,
    GroupingSpec,
    MetricSpec,
    SortSpec,
    TimeIntervalResolution,
)
from modules.search.aggregation.filters import normalize_aggregation_filter
from modules.search.aggregation.intervals import (
    DEFAULT_MAX_BUCKETS,
    resolve_grouping_interval,
)
from modules.search.contracts import ResolvedTimeRange
from modules.search.errors import SearchValidationError
from modules.search.streams import compose_widget_filter

DEFAULT_MAX_GROUPS = 2000
MAX_GROUPINGS = 2
MAX_METRICS = 3
DEFAULT_GROUP_ROWS = 50
MAX_SCALAR_ROWS = 1


@dataclass(frozen=True, slots=True)
class CompiledAggregation:
    """Store one compiled aggregate request."""

    widget_id: str
    query: str
    row_limit: int | None
    fetch_limit: int | None
    grouping_sources: tuple[tuple[str, str], ...]
    metric_aliases: tuple[tuple[str, str], ...]
    cache_key: str
    time_intervals: tuple[TimeIntervalResolution, ...]
    heavy: bool = False
    max_groups: int | None = None
    max_series: int | None = None
    series_fields: tuple[str, ...] = ()
    field_domains: tuple[tuple[str, frozenset[str]], ...] = ()
    cardinality_bounds: tuple[tuple[str, int], ...] = ()


@dataclass(frozen=True, slots=True)
class CompiledGrouping:
    """Store the compiled expression and source field for one grouping."""

    id: str
    expression: str
    source_name: str
    interval: TimeIntervalResolution | None = None


def compile_aggregation(
    query: str,
    request: AggregationRequest,
    time_range: ResolvedTimeRange | None = None,
    max_buckets: int = DEFAULT_MAX_BUCKETS,
    max_groups: int = DEFAULT_MAX_GROUPS,
) -> CompiledAggregation:
    """Compile one aggregate request to the supported LogsQL subset."""
    query = normalize_aggregation_filter(query)
    filter_clause = normalize_aggregation_filter(request.filter_clause)
    _require_filter_stage_query(query, "workspace query")
    _reject_optional_filter(filter_clause)
    groupings = request.data.groupings
    metrics = request.data.metrics
    if not metrics:
        raise SearchValidationError(
            "INVALID_AGGREGATION",
            "Aggregation requires at least one metric",
        )
    if len(groupings) > MAX_GROUPINGS:
        raise SearchValidationError(
            "INVALID_AGGREGATION",
            "Aggregation supports at most two groupings",
        )
    if len(metrics) > MAX_METRICS:
        raise SearchValidationError(
            "INVALID_AGGREGATION",
            "Aggregation supports at most three metrics",
        )
    _validate_groupings(groupings)
    # A group key may itself be named metric_0; both columns must survive stats.
    group_names = {group.field_name for group in groupings}
    aliases = (
        f"metric_{index}"
        for index in range(len(metrics) + len(group_names))
        if f"metric_{index}" not in group_names
    )
    metric_parts = tuple(_compile_metric(metric, next(aliases)) for metric in metrics)
    metric_aliases = tuple(
        (metric.id, alias)
        for metric, (_, alias) in zip(metrics, metric_parts, strict=True)
    )
    grouping_parts = tuple(
        _compile_grouping(grouping, time_range, max_buckets) for grouping in groupings
    )
    row_limit = _resolve_row_limit(request, max_groups)
    fetch_limit = max_groups + 1 if groupings else MAX_SCALAR_ROWS + 1
    filter_query = _compose_filter(query, filter_clause)
    stats = " | stats"
    if grouping_parts:
        stats += " by (" + ", ".join(part.expression for part in grouping_parts) + ")"
    stats += " " + ", ".join(part for part, _ in metric_parts)
    sort_clause = _compile_sort(
        request.data.sort,
        grouping_parts,
        metric_aliases,
        fetch_limit,
    )
    compiled_query = filter_query + stats + sort_clause
    return CompiledAggregation(
        widget_id=request.widget_id,
        query=compiled_query,
        row_limit=row_limit,
        fetch_limit=fetch_limit,
        grouping_sources=tuple((part.id, part.source_name) for part in grouping_parts),
        metric_aliases=metric_aliases,
        cache_key=compiled_query,
        time_intervals=tuple(
            part.interval for part in grouping_parts if part.interval is not None
        ),
    )


def _validate_groupings(groupings: tuple[GroupingSpec, ...]) -> None:
    if not groupings:
        return
    time_groupings = [grouping for grouping in groupings if grouping.kind == "time"]
    if not time_groupings:
        return
    if len(time_groupings) > 1:
        raise SearchValidationError(
            "INVALID_AGGREGATION",
            "At most one time grouping is supported",
        )
    grouping = time_groupings[0]
    if grouping.field_name != "_time" or not grouping.interval:
        raise SearchValidationError(
            "INVALID_AGGREGATION",
            "Time grouping requires the _time field and a bucket interval",
        )


def _compile_metric(metric: MetricSpec, alias: str) -> tuple[str, str]:
    if metric.aggregator == "count":
        target = (
            f"count({_field_arg(metric.field_name)})"
            if metric.field_name
            else "count()"
        )
        return f"{target} as {alias}", alias
    if metric.aggregator == "percentile":
        if metric.field_name is None or metric.percentile is None:
            raise SearchValidationError(
                "INVALID_AGGREGATION",
                "Percentile requires a field and percentile value",
            )
        if not math.isfinite(metric.percentile) or not 0 < metric.percentile < 1:
            raise SearchValidationError(
                "INVALID_AGGREGATION",
                "Percentile must be between 0 and 1",
            )
        target = f"quantile({metric.percentile}, {_quote_field(metric.field_name)})"
        condition = (
            f" if ({_quote_field(metric.field_name)}:*)" if metric.exclude_empty else ""
        )
        return f"{target}{condition} as {alias}", alias
    if metric.field_name is None:
        raise SearchValidationError(
            "INVALID_AGGREGATION",
            f"{metric.aggregator} requires a field",
        )
    function_name = {
        "sum": "sum",
        "avg": "avg",
        "min": "min",
        "max": "max",
        "cardinality": "count_uniq",
    }.get(metric.aggregator)
    if function_name is None:
        raise SearchValidationError(
            "INVALID_AGGREGATION",
            f"Unsupported metric {metric.aggregator}",
        )
    return f"{function_name}({_quote_field(metric.field_name)}) as {alias}", alias


def _compile_grouping(
    grouping: GroupingSpec,
    time_range: ResolvedTimeRange | None,
    max_buckets: int,
) -> CompiledGrouping:
    if grouping.kind == "field":
        if grouping.field_name.endswith("*"):
            raise SearchValidationError(
                "INVALID_AGGREGATION", "Choose a concrete grouping field"
            )
        return CompiledGrouping(
            id=grouping.id,
            expression=_quote_field(grouping.field_name),
            source_name=grouping.field_name,
        )
    if grouping.field_name != "_time" or not grouping.interval:
        raise SearchValidationError(
            "INVALID_AGGREGATION",
            "Time grouping requires the _time field and a bucket interval",
        )
    interval = resolve_grouping_interval(grouping, time_range, max_buckets)
    return CompiledGrouping(
        id=grouping.id,
        expression=f"_time:{interval.resolved_interval}",
        source_name="_time",
        interval=interval,
    )


def _compile_sort(
    sort_specs: tuple[SortSpec, ...],
    groupings: tuple[CompiledGrouping, ...],
    metrics: tuple[tuple[str, str], ...],
    fetch_limit: int,
) -> str:
    limit_clause = f" limit {fetch_limit}"
    if not sort_specs and any(group.source_name == "_time" for group in groupings):
        return f" | sort by ({_quote_field('_time')}){limit_clause}"
    if not sort_specs:
        return f" | limit {fetch_limit}"
    names = {
        **{grouping.id: _quote_field(grouping.source_name) for grouping in groupings},
        **{metric_id: alias for metric_id, alias in metrics},
    }
    clauses: list[str] = []
    for sort in sort_specs:
        target_id = sort.target_id
        if target_id not in names:
            raise SearchValidationError(
                "INVALID_AGGREGATION",
                f"Unknown sort target {target_id}",
            )
        direction = "desc" if sort.direction == "descending" else "asc"
        clauses.append(f"{names[target_id]} {direction}")
    return f" | sort by ({', '.join(clauses)}){limit_clause}"


def _resolve_row_limit(request: AggregationRequest, max_groups: int) -> int | None:
    groupings = request.data.groupings
    if not groupings:
        return MAX_SCALAR_ROWS
    if any(group.kind == "time" for group in groupings):
        return None
    return request.data.row_limit or min(DEFAULT_GROUP_ROWS, max_groups)


def _compose_filter(query: str, filter_clause: str) -> str:
    return compose_widget_filter(query.strip(), filter_clause.strip())


def _require_filter_stage_query(value: str, label: str) -> None:
    if not value.strip():
        raise SearchValidationError(
            "INVALID_QUERY", f"{label.capitalize()} must not be empty"
        )
    if _has_unquoted_pipe(value):
        raise SearchValidationError(
            "UNSUPPORTED_PIPELINE_QUERY",
            "Aggregation supports only filter-stage queries without pipelines",
        )


def _reject_optional_filter(value: str) -> None:
    if value.strip() and _has_unquoted_pipe(value):
        raise SearchValidationError(
            "UNSUPPORTED_PIPELINE_QUERY",
            "Aggregation supports only filter-stage queries without pipelines",
        )


def _has_unquoted_pipe(value: str) -> bool:
    quote: str | None = None
    escaped = False
    for character in value:
        if escaped:
            escaped = False
            continue
        if character == "\\" and quote != "`":
            escaped = True
            continue
        if quote is not None:
            if character == quote:
                quote = None
            continue
        if character in {'"', "'", "`"}:
            quote = character
            continue
        if character == "|":
            return True
    return False


def _field_arg(field_name: str | None) -> str:
    return _quote_field(field_name) if field_name else ""


def _quote_field(field_name: str) -> str:
    return json.dumps(field_name)
