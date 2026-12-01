"""Validate stored workspace configuration without accepting runtime results."""

import re
from datetime import datetime, timedelta
from typing import Annotated, Literal, Self

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

type Text = Annotated[str, StringConstraints(max_length=4096)]
type Name = Annotated[
    str, StringConstraints(min_length=1, max_length=4096, pattern=r"\S")
]
type QueryText = Annotated[str, StringConstraints(max_length=65536)]
type Positive = Annotated[int, Field(gt=0)]
type NonNegative = Annotated[int, Field(ge=0)]
type FieldKind = Literal[
    "string", "integer", "float", "duration_ms", "boolean", "timestamp", "json"
]
type Aggregator = Literal[
    "count", "sum", "avg", "min", "max", "percentile", "cardinality"
]
type Direction = Literal["ascending", "descending"]

_ALL_AGGREGATORS = {"count", "sum", "avg", "min", "max", "percentile", "cardinality"}
_ALLOWED = {
    "string": {"count", "cardinality"},
    "integer": _ALL_AGGREGATORS,
    "float": _ALL_AGGREGATORS,
    "duration_ms": _ALL_AGGREGATORS,
    "boolean": {"count", "cardinality"},
    "timestamp": {"count", "min", "max", "cardinality"},
    "json": {"count"},
}
_DURATION_PATTERN = re.compile(r"^(\d+)([smh])$")


def _unique(values: list[str] | list[int]) -> None:
    """Reject duplicate configuration identifiers."""
    if len(set(values)) != len(values):
        raise ValueError("Duplicate configuration identifiers")


class ConfigurationModel(BaseModel):
    """Forbid unknown properties and coercion in configuration documents."""

    model_config = ConfigDict(extra="forbid", strict=True, hide_input_in_errors=True)


class TimeRange(ConfigurationModel):
    """Store a relative preset, precise relative offsets, or an absolute range."""

    preset: Text | None
    startIso: Text | None
    endIso: Text | None
    relativeFrom: Text | None = None
    relativeUntil: Text | None = None

    @model_validator(mode="after")
    def validate_range(self) -> Self:
        """Check that exactly one range representation is present."""
        dates = []
        for value in (self.startIso, self.endIso):
            try:
                dates.append(datetime.fromisoformat(value) if value else None)
            except ValueError:
                dates.append(None)
        has_date_value = any(value is not None for value in (self.startIso, self.endIso))
        absolute = all(value is not None for value in dates)
        if has_date_value and not absolute:
            raise ValueError("Time range requires both absolute dates")
        precise = self.relativeFrom is not None or self.relativeUntil is not None
        if precise:
            if (
                not self.relativeFrom
                or not self.relativeUntil
                or self.preset
                or has_date_value
            ):
                raise ValueError("Time range precise relative fields are incomplete")
            from_duration = _parse_relative_duration(self.relativeFrom, "relativeFrom", positive=True)
            until_duration = _parse_relative_until(self.relativeUntil)
            if from_duration <= until_duration:
                raise ValueError("Time range relativeFrom must exceed relativeUntil")
            return self
        if bool(self.preset) == absolute:
            raise ValueError("Time range requires a preset or absolute dates")
        if self.preset and (self.relativeFrom or self.relativeUntil):
            raise ValueError("Time range representations cannot be combined")
        start, end = dates
        if start is not None and end is not None:
            try:
                ordered = start < end
            except TypeError as error:
                raise ValueError(
                    "Time range dates require compatible time zones"
                ) from error
            if not ordered:
                raise ValueError("Time range start must precede end")
        return self


def _parse_relative_duration(value: str, name: str, *, positive: bool) -> timedelta:
    """Parse one stored compact relative offset."""
    match = _DURATION_PATTERN.fullmatch(value)
    if match is None:
        raise ValueError(f"{name} must use the form 15m, 1h, or 30s")
    try:
        duration = timedelta(
            seconds=int(match.group(1)) * {"s": 1, "m": 60, "h": 3600}[match.group(2)]
        )
    except OverflowError:
        raise ValueError(f"{name} must be a valid relative interval") from None
    if (positive and duration <= timedelta(0)) or (not positive and duration < timedelta(0)):
        raise ValueError(f"{name} must be a valid relative interval")
    return duration


def _parse_relative_until(value: str) -> timedelta:
    """Parse a stored relative end offset, including the moving `now` value."""
    if value == "now":
        return timedelta(0)
    return _parse_relative_duration(value, "relativeUntil", positive=False)


class FieldProfile(ConfigurationModel):
    """Describe one configured field and its allowed aggregations."""

    fieldName: Name
    displayName: Name
    observedKind: FieldKind
    usageKind: FieldKind
    formatterHint: Text | None
    unit: Text | None
    visible: bool
    order: NonNegative
    allowedAggregators: Annotated[list[Aggregator], Field(max_length=7)]

    @model_validator(mode="after")
    def validate_aggregators(self) -> Self:
        """Reject duplicate or incompatible aggregations."""
        _unique(list(self.allowedAggregators))
        if not set(self.allowedAggregators) <= _ALLOWED[self.usageKind]:
            raise ValueError("Incompatible allowed aggregator")
        return self


class WidgetLayout(ConfigurationModel):
    """Describe the widget position and dimensions."""

    x: NonNegative
    y: NonNegative
    w: Positive
    h: Positive


class WidgetQuery(ConfigurationModel):
    """Store widget-specific search configuration."""

    filterClause: QueryText
    limit: Positive | None


class MetricSpec(ConfigurationModel):
    """Describe one aggregation metric."""

    excludeEmpty: bool = False
    id: Name
    aggregator: Aggregator
    fieldName: Text | None
    percentile: Annotated[float, Field(gt=0, lt=1, allow_inf_nan=False)] | None
    displayName: Text | None

    @model_validator(mode="after")
    def validate_metric(self) -> Self:
        """Check count and percentile argument combinations."""
        if self.aggregator == "count" and self.fieldName is not None:
            raise ValueError("Count must not select a field")
        if self.aggregator != "percentile" and self.percentile is not None:
            raise ValueError("Only percentile metrics accept percentile")
        if self.aggregator == "percentile" and self.percentile is None:
            raise ValueError("Percentile value is required")
        return self


class GroupingSpec(ConfigurationModel):
    """Describe a field or time grouping."""

    id: Name
    kind: Literal["field", "time"]
    fieldName: Name
    interval: Text | None

    @model_validator(mode="after")
    def validate_interval(self) -> Self:
        """Require an interval only for time grouping."""
        if self.kind == "field" and self.interval is not None:
            raise ValueError("Field grouping cannot have an interval")
        if self.kind == "time" and not (self.interval and self.interval.strip()):
            raise ValueError("Time grouping requires an interval")
        return self


class SortSpec(ConfigurationModel):
    """Describe sorting by an aggregation output identifier."""

    targetId: Name
    direction: Direction


class AggregationSpec(ConfigurationModel):
    """Store bounded aggregation configuration."""

    groupings: Annotated[list[GroupingSpec], Field(max_length=2)]
    metrics: Annotated[list[MetricSpec], Field(min_length=1, max_length=3)]
    sort: Annotated[list[SortSpec], Field(max_length=5)]
    rowLimit: Positive | None

    @model_validator(mode="after")
    def validate_references(self) -> Self:
        """Verify output identifiers and time grouping cardinality."""
        ids = [item.id for item in self.groupings] + [item.id for item in self.metrics]
        _unique(ids)
        if sum(item.kind == "time" for item in self.groupings) > 1:
            raise ValueError("Only one time grouping is allowed")
        if any(item.targetId not in ids for item in self.sort):
            raise ValueError("Sort target does not exist")
        return self


class VisualizationSpec(ConfigurationModel):
    """Store visualization presentation settings."""

    hideRepeatedGroupings: bool = False
    kind: Literal["single_number", "data_table", "bar", "line", "area"]
    unit: Text | None


class WidgetBase(ConfigurationModel):
    """Store shared widget configuration."""

    id: Name
    title: Name
    layout: WidgetLayout
    query: WidgetQuery


class AggregationWidgetSpec(WidgetBase):
    """Store an aggregation widget without query results."""

    titleMode: Literal["auto", "custom"] = "auto"
    kind: Literal["aggregation"]
    data: AggregationSpec
    visualization: VisualizationSpec


class MessageTableWidgetSpec(WidgetBase):
    """Store a message table without log events."""

    kind: Literal["message_table"]
    columns: Annotated[list[Name], Field(max_length=1024)]
    messageColumnSelected: bool = False
    showMessageInNewRow: bool
    sortField: Name
    sortDirection: Direction
    columnWidths: Annotated[
        dict[Name, Annotated[int, Field(le=10000)]], Field(max_length=1024)
    ] = Field(default_factory=dict)

    @model_validator(mode="after")
    def validate_columns(self) -> Self:
        """Validate unique columns and bounded persisted widths."""
        _unique(self.columns)
        if self.messageColumnSelected and "_msg" not in self.columns:
            raise ValueError("Selected message column is missing")
        for name, width in self.columnWidths.items():
            minimum = 145 if name == "_time" else 160 if name == "_msg" else 88
            if width < minimum:
                raise ValueError("Column width is below the minimum")
        return self


type WidgetSpec = Annotated[
    AggregationWidgetSpec | MessageTableWidgetSpec, Field(discriminator="kind")
]


def _validate_aggregation_fields(
    widget: AggregationWidgetSpec, fields: dict[str, FieldProfile]
) -> None:
    """Check aggregation references and field compatibility."""
    for grouping in widget.data.groupings:
        profile = fields.get(grouping.fieldName)
        if profile is None:
            raise ValueError("Grouping field does not exist")
        if grouping.kind == "time" and profile.usageKind != "timestamp":
            raise ValueError("Time grouping requires a timestamp field")
    for metric in widget.data.metrics:
        if metric.aggregator == "count":
            continue
        profile = fields.get(metric.fieldName or "")
        if profile is None or metric.aggregator not in profile.allowedAggregators:
            raise ValueError("Metric field does not allow aggregator")
        if metric.aggregator == "percentile" and profile.usageKind not in {
            "integer",
            "float",
            "duration_ms",
        }:
            raise ValueError("Percentile requires a numeric field")


class WorkspaceDocument(ConfigurationModel):
    """Store the complete versioned frontend workspace configuration."""

    timeZone: Text = ""
    schemaVersion: Literal[1]
    workspaceId: Name
    title: Name
    sourceId: Name
    streamIds: Annotated[list[Name], Field(max_length=1024)] = Field(
        default_factory=list
    )
    streamRevision: Name = "unspecified"
    query: QueryText
    timeRange: TimeRange
    refreshPolicy: Name
    fieldProfiles: Annotated[list[FieldProfile], Field(max_length=1024)]
    widgets: Annotated[list[WidgetSpec], Field(max_length=6)]

    @field_validator("schemaVersion", mode="before")
    @classmethod
    def validate_schema_version(cls, value: object) -> object:
        """Prevent booleans and floating values from matching integer literals."""
        if type(value) is not int:
            raise ValueError("Schema version must be an integer")
        return value

    @model_validator(mode="after")
    def validate_workspace(self) -> Self:
        """Validate identifiers and widget field references."""
        _unique(self.streamIds)
        _unique([field.fieldName for field in self.fieldProfiles])
        _unique([field.order for field in self.fieldProfiles])
        _unique([widget.id for widget in self.widgets])
        fields = {field.fieldName: field for field in self.fieldProfiles}
        for widget in self.widgets:
            if isinstance(widget, AggregationWidgetSpec):
                _validate_aggregation_fields(widget, fields)
            elif any(
                name not in fields for name in [*widget.columns, widget.sortField]
            ):
                raise ValueError("Message table field does not exist")
        return self
