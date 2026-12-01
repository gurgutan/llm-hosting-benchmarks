"""Typed contracts for bounded aggregation requests and results."""

from dataclasses import dataclass
from typing import Literal

from modules.core.types import JsonScalar

type AggregatorKind = Literal[
    "count",
    "sum",
    "avg",
    "min",
    "max",
    "percentile",
    "cardinality",
]
type GroupingKind = Literal["field", "time"]
type SortDirection = Literal["ascending", "descending"]


@dataclass(frozen=True, slots=True)
class MetricSpec:
    """Describe one aggregate metric."""

    id: str
    aggregator: AggregatorKind
    field_name: str | None
    percentile: float | None
    exclude_empty: bool = True


@dataclass(frozen=True, slots=True)
class GroupingSpec:
    """Describe one aggregate grouping."""

    id: str
    kind: GroupingKind
    field_name: str
    interval: str | None


@dataclass(frozen=True, slots=True)
class SortSpec:
    """Describe one aggregate sort target."""

    target_id: str
    direction: SortDirection


@dataclass(frozen=True, slots=True)
class AggregationSpec:
    """Describe one typed aggregation operation."""

    groupings: tuple[GroupingSpec, ...]
    metrics: tuple[MetricSpec, ...]
    sort: tuple[SortSpec, ...]
    row_limit: int | None


@dataclass(frozen=True, slots=True)
class AggregationRequest:
    """Describe one widget-scoped aggregate request."""

    widget_id: str
    filter_clause: str
    data: AggregationSpec


@dataclass(frozen=True, slots=True)
class AggregationRow:
    """Expose one normalized aggregate result row."""

    values: dict[str, JsonScalar]


@dataclass(frozen=True, slots=True)
class TimeIntervalResolution:
    """Expose the executed interval for one time grouping."""

    grouping_id: str
    requested_interval: str
    resolved_interval: str
    resolution_reason: Literal["auto", "bucket_budget"] | None
    bucket_count: int


@dataclass(frozen=True, slots=True)
class AggregationReady:
    """Expose one ready aggregate result."""

    widget_id: str
    status: Literal["ready"]
    rows: tuple[AggregationRow, ...]
    truncated: bool
    total_groups: int
    time_intervals: tuple[TimeIntervalResolution, ...] = ()


@dataclass(frozen=True, slots=True)
class AggregationError:
    """Expose one item-level aggregate failure."""

    widget_id: str
    status: Literal["error"]
    code: str
    message: str
    retryable: bool


type AggregationResult = AggregationReady | AggregationError
