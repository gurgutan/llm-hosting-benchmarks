"""Public request and response models for the prototype API."""

import math
import re
from datetime import datetime, timedelta
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from modules.core.types import JsonScalar
from modules.search.aggregation.contracts import (
    AggregationError,
    AggregationReady,
    AggregationRequest,
    AggregationResult,
    AggregationRow,
    AggregationSpec,
    GroupingSpec,
    MetricSpec,
    SortSpec,
)
from modules.search.contracts import (
    AbsoluteTimeRange,
    AggregateBatchRequest,
    AggregateBatchSnapshot,
    ContextRequest,
    ContextSnapshot,
    FieldRequest,
    FieldSnapshot,
    FieldValueRequest,
    FieldValueSnapshot,
    RelativeTimeRange,
    RequestedTimeRange,
    SearchHitsRequest,
    SearchHitsSnapshot,
    SearchPageSnapshot,
    SearchRequest,
    SearchSnapshot,
)

_DURATION_PATTERN = re.compile(r"^(\d+)([smh])$")


class RelativeTimeRangeInput(BaseModel):
    """Accept a legacy duration or two compact relative boundaries."""

    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    type: Literal["relative"]
    duration: str | None = None
    from_offset: str | None = Field(default=None, alias="from")
    until: str | None = None

    @model_validator(mode="after")
    def validate_range(self) -> RelativeTimeRangeInput:
        """Require either the legacy duration or an ordered relative window."""
        legacy = self.duration is not None
        precise = self.from_offset is not None or self.until is not None
        if legacy and precise:
            raise ValueError("relative range must use duration or from/until")
        if legacy:
            _parse_positive_duration(self.duration, "duration")
            return self
        if self.from_offset is None or self.until is None:
            raise ValueError("relative range requires from and until")
        from_duration = _parse_positive_duration(self.from_offset, "from")
        until_duration = _parse_until(self.until)
        if from_duration <= until_duration:
            raise ValueError("relative range requires from after until")
        return self


class AbsoluteTimeRangeInput(BaseModel):
    """Accept a bounded absolute interval."""

    model_config = ConfigDict(extra="forbid")

    type: Literal["absolute"]
    start: datetime
    end: datetime

    @model_validator(mode="after")
    def validate_interval(self) -> AbsoluteTimeRangeInput:
        """Require an aware, increasing interval."""
        if self.start.tzinfo is None or self.end.tzinfo is None:
            raise ValueError("start and end must include a timezone")
        try:
            duration = self.end - self.start
        except OverflowError, ValueError:
            raise ValueError("time range is invalid") from None
        if duration <= timedelta(0):
            raise ValueError("time range must have start before end")
        return self


TimeRangeInput = Annotated[
    RelativeTimeRangeInput | AbsoluteTimeRangeInput,
    Field(discriminator="type"),
]


class StreamSelectionInput(BaseModel):
    """Accept optional source catalogue selections on every search operation."""

    source_id: str | None = Field(
        default=None, min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$"
    )
    stream_ids: list[str] = Field(default_factory=list)
    stream_revision: str | None = Field(default=None, max_length=64)


class SearchRequestInput(StreamSelectionInput):
    """Validate one fixed-screen search request."""

    model_config = ConfigDict(extra="forbid")

    query: str = Field(max_length=8192)
    time_range: TimeRangeInput
    limit: int = Field(
        default=200,
        ge=1,
        description=(
            "Positive integer row limit. Values above 10000 are accepted and "
            "clamped to 10000 before execution; omitted values use 200."
        ),
    )
    filter_clause: str = Field(default_factory=str, max_length=8192)
    offset: int | None = Field(
        default=None,
        ge=0,
        description=(
            "Page offset, no greater than query_limits.max_page_offset. "
            "A larger offset returns PAGE_OFFSET_EXCEEDED (HTTP 400) before upstream work. "
            "Export with offset=0 and limit=10000 remains available."
        ),
    )
    sort_field: str = Field(default="_time", min_length=1, max_length=256)
    sort_direction: Literal["ascending", "descending"] = "descending"

    @field_validator("limit")
    @classmethod
    def clamp_limit(cls, value: int) -> int:
        """Cap the row count after validating a positive integer."""
        return min(value, 10000)

    @field_validator("query")
    @classmethod
    def validate_query(cls, value: str) -> str:
        """Normalize a blank query to the all-events filter."""
        return value if value.strip() else "*"

    def to_domain(self) -> SearchRequest:
        """Convert validated transport input to the application contract."""
        return SearchRequest(
            query=self.query,
            time_range=_to_time_range(self.time_range),
            limit=self.limit,
            stream_ids=tuple(self.stream_ids),
            stream_revision=self.stream_revision,
            filter_clause=self.filter_clause,
            offset=self.offset,
            sort_field=self.sort_field,
            sort_direction=self.sort_direction,
        )


class SearchPageRequestInput(SearchRequestInput):
    """Validate a sorted event page independently of its count."""

    limit: int = Field(
        default=100,
        ge=1,
        description=(
            "Positive integer page size. Values above 10000 are accepted and "
            "clamped to 10000 before execution. One extra row is requested "
            "for has_next and excluded from the response."
        ),
    )
    offset: int = Field(
        default=0,
        ge=0,
        description=(
            "Page offset, no greater than query_limits.max_page_offset. "
            "A larger offset returns PAGE_OFFSET_EXCEEDED (HTTP 400) before upstream work. "
            "Export with offset=0 and limit=10000 remains available."
        ),
    )


class SearchHitsRequestInput(StreamSelectionInput):
    """Validate a count for the absolute scope resolved by a search page."""

    model_config = ConfigDict(extra="forbid")

    query: str = Field(max_length=8192)
    time_range: AbsoluteTimeRangeInput
    filter_clause: str = Field(default_factory=str, max_length=8192)

    @field_validator("query")
    @classmethod
    def validate_query(cls, value: str) -> str:
        """Normalize a blank query to the all-events filter."""
        return value if value.strip() else "*"

    def to_domain(self) -> SearchHitsRequest:
        """Convert validated transport input to the fixed count contract."""
        return SearchHitsRequest(
            query=self.query,
            time_range=AbsoluteTimeRange(
                start=self.time_range.start, end=self.time_range.end
            ),
            stream_ids=tuple(self.stream_ids),
            stream_revision=self.stream_revision,
            filter_clause=self.filter_clause,
        )


class ContextRequestInput(StreamSelectionInput):
    """Validate one event context request."""

    model_config = ConfigDict(extra="forbid")

    query: str = Field(max_length=8192)
    event_time: datetime
    limit: int = Field(default=11, ge=1, le=1000)

    @model_validator(mode="after")
    def validate_context(self) -> ContextRequestInput:
        """Require an aware event timestamp and a meaningful query."""
        self.query = self.query if self.query.strip() else "*"
        if self.event_time.tzinfo is None:
            raise ValueError("event_time must include a timezone")
        return self

    def to_domain(self) -> ContextRequest:
        """Convert validated transport input to the application contract."""
        return ContextRequest(
            query=self.query,
            event_time=self.event_time,
            limit=self.limit,
            stream_ids=tuple(self.stream_ids),
            stream_revision=self.stream_revision,
        )


class FieldRequestInput(StreamSelectionInput):
    """Validate one explicit field-name request."""

    model_config = ConfigDict(extra="forbid")

    query: str = Field(max_length=8192)
    time_range: TimeRangeInput
    limit: int = Field(default=50, ge=1, le=100)

    @field_validator("query")
    @classmethod
    def validate_query(cls, value: str) -> str:
        """Normalize a blank query to the all-events filter."""
        return value if value.strip() else "*"

    def to_domain(self) -> FieldRequest:
        """Convert validated transport input to the application contract."""
        return FieldRequest(
            query=self.query,
            time_range=_to_time_range(self.time_range),
            limit=self.limit,
            stream_ids=tuple(self.stream_ids),
            stream_revision=self.stream_revision,
        )


class FieldValueRequestInput(StreamSelectionInput):
    """Validate one bounded field-value request."""

    model_config = ConfigDict(extra="forbid")

    query: str = Field(max_length=8192)
    time_range: TimeRangeInput
    field: str = Field(
        min_length=1, max_length=256, pattern=r"^[A-Za-z_][A-Za-z0-9_.-]*$"
    )
    limit: int = Field(default=50, ge=1, le=50)

    def to_domain(self) -> FieldValueRequest:
        """Convert the validated transport input to the domain contract."""
        return FieldValueRequest(
            query=self.query if self.query.strip() else "*",
            time_range=_to_time_range(self.time_range),
            field=self.field,
            limit=self.limit,
            stream_ids=tuple(self.stream_ids),
            stream_revision=self.stream_revision,
        )


class AggregateMetricInput(BaseModel):
    """Validate one aggregate metric."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=128)
    aggregator: Literal[
        "count", "sum", "avg", "min", "max", "percentile", "cardinality"
    ]
    field_name: str | None = Field(default=None, max_length=256)
    percentile: float | None = Field(default=None)
    exclude_empty: bool = True

    @model_validator(mode="after")
    def validate_metric(self) -> AggregateMetricInput:
        """Require the fields needed by the selected aggregator."""
        if self.aggregator == "count":
            return self
        if self.aggregator == "percentile":
            if self.field_name is None or self.percentile is None:
                raise ValueError("percentile requires field_name and percentile")
            if not math.isfinite(self.percentile) or not 0 < self.percentile < 1:
                raise ValueError("percentile must be between 0 and 1")
            return self
        if self.field_name is None:
            raise ValueError(f"{self.aggregator} requires field_name")
        return self

    def to_domain(self) -> MetricSpec:
        """Convert the validated metric to the domain contract."""
        return MetricSpec(
            id=self.id,
            aggregator=self.aggregator,
            field_name=self.field_name,
            percentile=self.percentile,
            exclude_empty=self.exclude_empty,
        )


class AggregateGroupingInput(BaseModel):
    """Validate one aggregate grouping."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=128)
    kind: Literal["field", "time"]
    field_name: str = Field(min_length=1, max_length=256)
    interval: str | None = Field(default=None, pattern=r"^(auto|[1-9]\d*[smhd])$")

    @model_validator(mode="after")
    def validate_grouping(self) -> AggregateGroupingInput:
        """Require an interval for time groupings only."""
        if self.kind == "time":
            if self.field_name != "_time" or self.interval is None:
                raise ValueError("time grouping requires _time and interval")
            return self
        if self.interval is not None:
            raise ValueError("field grouping does not support interval")
        return self

    def to_domain(self) -> GroupingSpec:
        """Convert the validated grouping to the domain contract."""
        return GroupingSpec(
            id=self.id,
            kind=self.kind,
            field_name=self.field_name,
            interval=self.interval,
        )


class AggregateSortInput(BaseModel):
    """Validate one aggregate sort descriptor."""

    model_config = ConfigDict(extra="forbid")

    target_id: str = Field(min_length=1, max_length=128)
    direction: Literal["ascending", "descending"]

    def to_domain(self) -> SortSpec:
        """Convert the validated sort descriptor to the domain contract."""
        return SortSpec(target_id=self.target_id, direction=self.direction)


class AggregateDataInput(BaseModel):
    """Validate one aggregate data specification."""

    model_config = ConfigDict(extra="forbid")

    groupings: list[AggregateGroupingInput] = Field(default_factory=list, max_length=2)
    metrics: list[AggregateMetricInput] = Field(min_length=1, max_length=3)
    sort: list[AggregateSortInput] = Field(default_factory=list, max_length=5)
    row_limit: int | None = Field(default=None, ge=1, strict=True)

    @model_validator(mode="after")
    def validate_data(self) -> AggregateDataInput:
        """Require compatible grouping, sort, and row-limit combinations."""
        if len({item.id for item in self.groupings}) != len(self.groupings):
            raise ValueError("groupings must use unique ids")
        if len({item.id for item in self.metrics}) != len(self.metrics):
            raise ValueError("metrics must use unique ids")
        time_groupings = [item for item in self.groupings if item.kind == "time"]
        if len(time_groupings) > 1:
            raise ValueError("at most one time grouping is supported")
        targets = {item.id for item in self.groupings} | {
            item.id for item in self.metrics
        }
        sort_targets = [item.target_id for item in self.sort]
        if len(set(sort_targets)) != len(sort_targets):
            raise ValueError("sort targets must be unique")
        if any(target not in targets for target in sort_targets):
            raise ValueError("sort target must reference a grouping or metric")
        return self

    def to_domain(self) -> AggregationSpec:
        """Convert the validated data spec to the domain contract."""
        return AggregationSpec(
            groupings=tuple(item.to_domain() for item in self.groupings),
            metrics=tuple(item.to_domain() for item in self.metrics),
            sort=tuple(item.to_domain() for item in self.sort),
            row_limit=self.row_limit,
        )


class AggregateWidgetInput(BaseModel):
    """Validate one aggregate widget execution request."""

    model_config = ConfigDict(extra="forbid")

    widget_id: str = Field(min_length=1, max_length=128)
    filter_clause: str = Field(default="", max_length=8192)
    data: AggregateDataInput

    def to_domain(self) -> AggregationRequest:
        """Convert the validated widget request to the domain contract."""
        return AggregationRequest(
            widget_id=self.widget_id,
            filter_clause=self.filter_clause,
            data=self.data.to_domain(),
        )


class AggregateBatchRequestInput(StreamSelectionInput):
    """Validate one aggregate batch request."""

    model_config = ConfigDict(extra="forbid")

    query: str = Field(max_length=8192)
    time_range: TimeRangeInput
    widgets: list[AggregateWidgetInput] = Field(min_length=1, max_length=6)

    @field_validator("query")
    @classmethod
    def validate_query(cls, value: str) -> str:
        """Normalize a blank workspace query to the all-events filter."""
        return value if value.strip() else "*"

    @model_validator(mode="after")
    def validate_widgets(self) -> AggregateBatchRequestInput:
        """Require unique widget ids inside the batch."""
        widget_ids = [item.widget_id for item in self.widgets]
        if len(set(widget_ids)) != len(widget_ids):
            raise ValueError("widgets must use unique ids")
        return self

    def to_domain(self) -> AggregateBatchRequest:
        """Convert the validated batch request to the domain contract."""
        return AggregateBatchRequest(
            query=self.query,
            time_range=_to_time_range(self.time_range),
            widgets=tuple(item.to_domain() for item in self.widgets),
            stream_ids=tuple(self.stream_ids),
            stream_revision=self.stream_revision,
        )


class ResolvedTimeRangeOutput(BaseModel):
    """Expose the absolute interval used by the backend."""

    start: datetime
    end: datetime


class HitsOutput(BaseModel):
    """Expose the fixed aggregate hits series."""

    timestamps: list[datetime]
    values: list[int]
    total: int


class WarningOutput(BaseModel):
    """Expose a recoverable partial-search failure."""

    code: str
    message: str
    retryable: bool


class TimingsOutput(BaseModel):
    """Expose search operation timings in milliseconds."""

    total: int
    logs: int
    hits: int


class ErrorDetailOutput(BaseModel):
    """Expose one normalized application failure."""

    code: str
    message: str
    retryable: bool
    request_id: str


class ErrorOutput(BaseModel):
    """Wrap the stable public error detail."""

    error: ErrorDetailOutput


class SearchSnapshotOutput(BaseModel):
    """Expose one coherent fixed-screen snapshot."""

    request_id: str
    source_id: str
    resolved_time_range: ResolvedTimeRangeOutput
    logs: list[dict[str, object]]
    hits: HitsOutput
    warnings: list[WarningOutput]
    timings_ms: TimingsOutput
    has_next: bool = False
    total_count: int | None = None

    @classmethod
    def from_domain(cls, snapshot: SearchSnapshot) -> SearchSnapshotOutput:
        """Build the public response without source transport details."""
        return cls(
            request_id=snapshot.request_id,
            source_id=snapshot.source_id,
            resolved_time_range=ResolvedTimeRangeOutput(
                start=snapshot.resolved_time_range.start,
                end=snapshot.resolved_time_range.end,
            ),
            logs=[event.fields for event in snapshot.logs],
            has_next=snapshot.has_next,
            total_count=snapshot.total_count,
            hits=HitsOutput(
                timestamps=list(snapshot.hits.timestamps),
                values=list(snapshot.hits.values),
                total=snapshot.hits.total,
            ),
            warnings=[
                WarningOutput(
                    code=warning.code,
                    message=warning.message,
                    retryable=warning.retryable,
                )
                for warning in snapshot.warnings
            ],
            timings_ms=TimingsOutput(
                total=snapshot.timings_ms.total,
                logs=snapshot.timings_ms.logs,
                hits=snapshot.timings_ms.hits,
            ),
        )


class SearchPageSnapshotOutput(BaseModel):
    """Expose events and pagination without waiting for exact hits."""

    request_id: str
    source_id: str
    resolved_time_range: ResolvedTimeRangeOutput
    logs: list[dict[str, object]]
    has_next: bool
    warnings: list[WarningOutput]
    timings_ms: TimingsOutput

    @classmethod
    def from_domain(cls, snapshot: SearchPageSnapshot) -> SearchPageSnapshotOutput:
        """Build the public event page without a synthetic count."""
        return cls(
            request_id=snapshot.request_id,
            source_id=snapshot.source_id,
            resolved_time_range=ResolvedTimeRangeOutput(
                start=snapshot.resolved_time_range.start,
                end=snapshot.resolved_time_range.end,
            ),
            logs=[event.fields for event in snapshot.logs],
            has_next=snapshot.has_next,
            warnings=[
                WarningOutput(
                    code=warning.code,
                    message=warning.message,
                    retryable=warning.retryable,
                )
                for warning in snapshot.warnings
            ],
            timings_ms=TimingsOutput(
                total=snapshot.timings_ms.total,
                logs=snapshot.timings_ms.logs,
                hits=snapshot.timings_ms.hits,
            ),
        )


class SearchHitsSnapshotOutput(BaseModel):
    """Expose independently counted hits over a fixed search scope."""

    request_id: str
    source_id: str
    resolved_time_range: ResolvedTimeRangeOutput
    hits: HitsOutput
    timings_ms: TimingsOutput

    @classmethod
    def from_domain(cls, snapshot: SearchHitsSnapshot) -> SearchHitsSnapshotOutput:
        """Build a successful count response with no failure placeholder."""
        return cls(
            request_id=snapshot.request_id,
            source_id=snapshot.source_id,
            resolved_time_range=ResolvedTimeRangeOutput(
                start=snapshot.resolved_time_range.start,
                end=snapshot.resolved_time_range.end,
            ),
            hits=HitsOutput(
                timestamps=list(snapshot.hits.timestamps),
                values=list(snapshot.hits.values),
                total=snapshot.hits.total,
            ),
            timings_ms=TimingsOutput(
                total=snapshot.timings_ms.total,
                logs=snapshot.timings_ms.logs,
                hits=snapshot.timings_ms.hits,
            ),
        )


class ContextSnapshotOutput(BaseModel):
    """Expose events surrounding one selected event."""

    request_id: str
    source_id: str
    resolved_time_range: ResolvedTimeRangeOutput
    logs: list[dict[str, object]]

    @classmethod
    def from_domain(cls, snapshot: ContextSnapshot) -> ContextSnapshotOutput:
        """Build the public context response."""
        return cls(
            request_id=snapshot.request_id,
            source_id=snapshot.source_id,
            resolved_time_range=ResolvedTimeRangeOutput(
                start=snapshot.resolved_time_range.start,
                end=snapshot.resolved_time_range.end,
            ),
            logs=[event.fields for event in snapshot.logs],
        )


class FieldSnapshotOutput(BaseModel):
    """Expose field names for one search interval."""

    request_id: str
    source_id: str
    resolved_time_range: ResolvedTimeRangeOutput
    fields: list[str]

    @classmethod
    def from_domain(cls, snapshot: FieldSnapshot) -> FieldSnapshotOutput:
        """Build the public field-name response."""
        return cls(
            request_id=snapshot.request_id,
            source_id=snapshot.source_id,
            resolved_time_range=ResolvedTimeRangeOutput(
                start=snapshot.resolved_time_range.start,
                end=snapshot.resolved_time_range.end,
            ),
            fields=list(snapshot.fields),
        )


class FieldValueOutput(BaseModel):
    """Expose one suggested field value without source details."""

    value: str
    hits: int


class FieldValueSnapshotOutput(BaseModel):
    """Expose a bounded field-value response."""

    request_id: str
    source_id: str
    resolved_time_range: ResolvedTimeRangeOutput
    values: list[FieldValueOutput]
    truncated: bool

    @classmethod
    def from_domain(cls, snapshot: FieldValueSnapshot) -> FieldValueSnapshotOutput:
        """Build the public field-value response."""
        return cls(
            request_id=snapshot.request_id,
            source_id=snapshot.source_id,
            resolved_time_range=ResolvedTimeRangeOutput(
                start=snapshot.resolved_time_range.start,
                end=snapshot.resolved_time_range.end,
            ),
            values=[
                FieldValueOutput(value=item.value, hits=item.hits)
                for item in snapshot.values
            ],
            truncated=snapshot.truncated,
        )


class AggregationRowOutput(BaseModel):
    """Expose one aggregate row."""

    values: dict[str, JsonScalar]

    @classmethod
    def from_domain(cls, row: AggregationRow) -> AggregationRowOutput:
        """Build the public aggregate row."""
        return cls(values=row.values)


class TimeIntervalResolutionOutput(BaseModel):
    """Expose the server-owned executed interval for one time grouping."""

    grouping_id: str
    requested_interval: str
    resolved_interval: str
    resolution_reason: Literal["auto", "bucket_budget"] | None
    bucket_count: int = Field(gt=0)


class AggregationReadyOutput(BaseModel):
    """Expose one ready aggregate result."""

    status: Literal["ready"]
    widget_id: str
    rows: list[AggregationRowOutput]
    truncated: bool
    total_groups: int = Field(ge=0)
    time_intervals: list[TimeIntervalResolutionOutput] = Field(default_factory=list)

    @classmethod
    def from_domain(cls, result: AggregationReady) -> AggregationReadyOutput:
        """Build the ready aggregate result."""
        return cls(
            status="ready",
            widget_id=result.widget_id,
            rows=[AggregationRowOutput.from_domain(row) for row in result.rows],
            truncated=result.truncated,
            total_groups=result.total_groups,
            time_intervals=[
                TimeIntervalResolutionOutput(
                    grouping_id=interval.grouping_id,
                    requested_interval=interval.requested_interval,
                    resolved_interval=interval.resolved_interval,
                    resolution_reason=interval.resolution_reason,
                    bucket_count=interval.bucket_count,
                )
                for interval in result.time_intervals
            ],
        )


class AggregationErrorOutput(BaseModel):
    """Expose one item-level aggregate error."""

    status: Literal["error"]
    widget_id: str
    code: str
    message: str
    retryable: bool

    @classmethod
    def from_domain(cls, result: AggregationError) -> AggregationErrorOutput:
        """Build the item-level aggregate error."""
        return cls(
            status="error",
            widget_id=result.widget_id,
            code=result.code,
            message=result.message,
            retryable=result.retryable,
        )


AggregationItemOutput = Annotated[
    AggregationReadyOutput | AggregationErrorOutput,
    Field(discriminator="status"),
]


class AggregateBatchSnapshotOutput(BaseModel):
    """Expose one aggregate batch snapshot."""

    request_id: str
    source_id: str
    resolved_time_range: ResolvedTimeRangeOutput
    results: list[AggregationItemOutput]

    @classmethod
    def from_domain(
        cls, snapshot: AggregateBatchSnapshot
    ) -> AggregateBatchSnapshotOutput:
        """Build the public aggregate batch response."""
        return cls(
            request_id=snapshot.request_id,
            source_id=snapshot.source_id,
            resolved_time_range=ResolvedTimeRangeOutput(
                start=snapshot.resolved_time_range.start,
                end=snapshot.resolved_time_range.end,
            ),
            results=[_aggregate_item_output(item) for item in snapshot.results],
        )


def _aggregate_item_output(result: AggregationResult) -> AggregationItemOutput:
    if isinstance(result, AggregationReady):
        return AggregationReadyOutput.from_domain(result)
    return AggregationErrorOutput.from_domain(result)


def _parse_duration(value: str) -> timedelta:
    match = _DURATION_PATTERN.fullmatch(value)
    if match is None:
        raise ValueError("duration must use the form 15m, 1h, or 30s")
    count = int(match.group(1))
    unit = match.group(2)
    seconds_per_unit = {"s": 1, "m": 60, "h": 3600}
    return timedelta(seconds=count * seconds_per_unit[unit])


def _parse_positive_duration(value: str | None, name: str) -> timedelta:
    """Parse a strictly positive compact duration for a named boundary."""
    try:
        duration = _parse_duration(value) if value is not None else None
    except OverflowError, TypeError, ValueError:
        duration = None
    if duration is None or duration <= timedelta(0):
        raise ValueError(f"{name} must be a positive finite interval")
    return duration


def _parse_until(value: str) -> timedelta:
    """Parse the relative end offset, allowing the moving `now` boundary."""
    if value == "now":
        return timedelta(0)
    try:
        duration = _parse_duration(value)
    except OverflowError, TypeError, ValueError:
        raise ValueError(
            "until must be now or a non-negative finite interval"
        ) from None
    if duration < timedelta(0):
        raise ValueError("until must be now or a non-negative finite interval")
    return duration


def _to_time_range(value: TimeRangeInput) -> RequestedTimeRange:
    if isinstance(value, RelativeTimeRangeInput):
        if value.duration is not None:
            return RelativeTimeRange(duration=_parse_duration(value.duration))
        from_duration = _parse_positive_duration(value.from_offset, "from")
        until_duration = _parse_until(value.until or "")
        return RelativeTimeRange(
            duration=from_duration - until_duration,
            until=until_duration,
        )
    return AbsoluteTimeRange(start=value.start, end=value.end)
