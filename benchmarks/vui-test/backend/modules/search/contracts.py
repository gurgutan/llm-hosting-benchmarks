"""Typed contracts for the search application module."""

from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Protocol

from modules.core.types import JsonValue
from modules.search.aggregation.contracts import AggregationRequest, AggregationResult
from modules.search.streams import StreamCatalogSnapshot


@dataclass(frozen=True, slots=True)
class QuerySpec:
    """Describe one bounded VictoriaLogs log query."""

    query: str
    start: datetime
    end: datetime
    limit: int
    timeout_seconds: float
    offset: int = 0
    sort_field: str | None = None
    sort_direction: str = "descending"
    deadline: float | None = None
    request_id: str | None = None


@dataclass(frozen=True, slots=True)
class HitsSpec:
    """Describe one bounded VictoriaLogs hits query."""

    query: str
    start: datetime
    end: datetime
    step: str
    timeout_seconds: float
    deadline: float | None = None
    request_id: str | None = None


@dataclass(frozen=True, slots=True)
class FieldSpec:
    """Describe one bounded VictoriaLogs field-name query."""

    query: str
    start: datetime
    end: datetime
    limit: int
    timeout_seconds: float
    deadline: float | None = None
    request_id: str | None = None


@dataclass(frozen=True, slots=True)
class FieldValueSpec:
    """Describe one bounded VictoriaLogs field-value request."""

    query: str
    start: datetime
    end: datetime
    field: str
    limit: int
    timeout_seconds: float
    deadline: float | None = None
    request_id: str | None = None


@dataclass(frozen=True, slots=True)
class FieldValue:
    """Represent one VictoriaLogs field value and its matching-hit count."""

    value: str
    hits: int


@dataclass(frozen=True, slots=True)
class AggregateQuerySpec:
    """Describe one bounded VictoriaLogs aggregate query."""

    query: str
    start: datetime
    end: datetime
    limit: int | None
    timeout_seconds: float
    deadline: float | None = None
    request_id: str | None = None
    heavy: bool = False


@dataclass(frozen=True, slots=True)
class StreamsSpec:
    """Describe one rolling, bounded native stream catalogue query."""

    start: datetime
    end: datetime
    timeout_seconds: float
    deadline: float | None = None
    request_id: str | None = None


@dataclass(frozen=True, slots=True)
class LogEvent:
    """Represent one field map returned by VictoriaLogs."""

    fields: dict[str, JsonValue]


@dataclass(frozen=True, slots=True)
class HitsSeries:
    """Represent the aggregate hits chart for one search."""

    timestamps: tuple[datetime, ...]
    values: tuple[int, ...]
    total: int


@dataclass(frozen=True, slots=True)
class RelativeTimeRange:
    """Describe a relative interval and its offset from the request start."""

    duration: timedelta
    until: timedelta = timedelta(0)


@dataclass(frozen=True, slots=True)
class AbsoluteTimeRange:
    """Describe a fixed absolute time range."""

    start: datetime
    end: datetime


type RequestedTimeRange = RelativeTimeRange | AbsoluteTimeRange


@dataclass(frozen=True, slots=True)
class ResolvedTimeRange:
    """Store the absolute interval shared by all search operations."""

    start: datetime
    end: datetime


@dataclass(frozen=True, slots=True)
class SearchRequest:
    """Describe a user search request."""

    query: str
    time_range: RequestedTimeRange
    limit: int
    stream_ids: tuple[str, ...] = ()
    stream_revision: str | None = None
    filter_clause: str = ""
    offset: int | None = None
    sort_field: str = "_time"
    sort_direction: str = "descending"


@dataclass(frozen=True, slots=True)
class SearchHitsRequest:
    """Describe a count request over an already fixed search interval."""

    query: str
    time_range: AbsoluteTimeRange
    stream_ids: tuple[str, ...] = ()
    stream_revision: str | None = None
    filter_clause: str = ""


@dataclass(frozen=True, slots=True)
class SearchWarning:
    """Describe a recoverable part of a search snapshot."""

    code: str
    message: str
    retryable: bool


@dataclass(frozen=True, slots=True)
class ContextRequest:
    """Describe a context window around one selected event."""

    query: str
    event_time: datetime
    limit: int
    stream_ids: tuple[str, ...] = ()
    stream_revision: str | None = None


@dataclass(frozen=True, slots=True)
class ContextSnapshot:
    """Return events surrounding one selected event."""

    request_id: str
    source_id: str
    resolved_time_range: ResolvedTimeRange
    logs: tuple[LogEvent, ...]


@dataclass(frozen=True, slots=True)
class FieldRequest:
    """Describe a bounded field-name discovery request."""

    query: str
    time_range: RequestedTimeRange
    limit: int
    stream_ids: tuple[str, ...] = ()
    stream_revision: str | None = None


@dataclass(frozen=True, slots=True)
class FieldSnapshot:
    """Return field names for one resolved search interval."""

    request_id: str
    source_id: str
    resolved_time_range: ResolvedTimeRange
    fields: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class FieldValueRequest:
    """Describe a bounded field-value discovery request."""

    query: str
    time_range: RequestedTimeRange
    field: str
    limit: int
    stream_ids: tuple[str, ...] = ()
    stream_revision: str | None = None


@dataclass(frozen=True, slots=True)
class FieldValueSnapshot:
    """Return potentially incomplete values for one field interval."""

    request_id: str
    source_id: str
    resolved_time_range: ResolvedTimeRange
    values: tuple[FieldValue, ...]
    truncated: bool


@dataclass(frozen=True, slots=True)
class AggregateBatchRequest:
    """Describe one bounded aggregate batch."""

    query: str
    time_range: RequestedTimeRange
    widgets: tuple[AggregationRequest, ...]
    stream_ids: tuple[str, ...] = ()
    stream_revision: str | None = None


@dataclass(frozen=True, slots=True)
class AggregateBatchSnapshot:
    """Return item-level aggregate results over one resolved interval."""

    request_id: str
    source_id: str
    resolved_time_range: ResolvedTimeRange
    results: tuple[AggregationResult, ...]


@dataclass(frozen=True, slots=True)
class SearchTimings:
    """Expose elapsed search and upstream operation times in milliseconds."""

    total: int
    logs: int
    hits: int


@dataclass(frozen=True, slots=True)
class SearchSnapshot:
    """Return one coherent snapshot of logs and aggregate hits."""

    request_id: str
    source_id: str
    resolved_time_range: ResolvedTimeRange
    logs: tuple[LogEvent, ...]
    hits: HitsSeries
    warnings: tuple[SearchWarning, ...]
    timings_ms: SearchTimings
    has_next: bool = False
    total_count: int | None = None


@dataclass(frozen=True, slots=True)
class SearchPageSnapshot:
    """Return a page and navigation sentinel independently of the count."""

    request_id: str
    source_id: str
    resolved_time_range: ResolvedTimeRange
    logs: tuple[LogEvent, ...]
    has_next: bool
    warnings: tuple[SearchWarning, ...]
    timings_ms: SearchTimings


@dataclass(frozen=True, slots=True)
class SearchHitsSnapshot:
    """Return exact hits for an independently counted search interval."""

    request_id: str
    source_id: str
    resolved_time_range: ResolvedTimeRange
    hits: HitsSeries
    timings_ms: SearchTimings


class SearchExecutor(Protocol):
    """Define the search operations consumed by the HTTP module."""

    async def streams(self) -> StreamCatalogSnapshot:
        """Discover source streams."""
        ...

    async def execute(self, request: SearchRequest, /) -> SearchSnapshot:
        """Execute a search snapshot."""
        ...

    async def page(self, request: SearchRequest, /) -> SearchPageSnapshot:
        """Load one search page without counting matching events."""
        ...

    async def hits(self, request: SearchHitsRequest, /) -> SearchHitsSnapshot:
        """Count events over the page's absolute search interval."""
        ...

    async def context(self, request: ContextRequest, /) -> ContextSnapshot:
        """Load an event context window."""
        ...

    async def fields(self, request: FieldRequest, /) -> FieldSnapshot:
        """Discover field names."""
        ...

    async def field_values(self, request: FieldValueRequest, /) -> FieldValueSnapshot:
        """Discover field values."""
        ...

    async def aggregate(
        self, request: AggregateBatchRequest, /
    ) -> AggregateBatchSnapshot:
        """Execute aggregate widgets."""
        ...
