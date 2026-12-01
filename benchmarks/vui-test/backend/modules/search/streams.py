"""Discover native streams and compile stateless source-scoped selections."""

import re
from datetime import datetime
from hashlib import sha256
from typing import Literal

from pydantic import BaseModel

from modules.search.errors import SearchValidationError


def validate_filter(value: str) -> str:
    """Reject pipelines and unbalanced filter delimiters outside literals."""
    quote: str | None = None
    escaped = False
    stack: list[str] = []
    for character in value:
        if escaped:
            escaped = False
        elif character == "\\" and quote != "`":
            escaped = True
        elif quote:
            if character == quote:
                quote = None
        elif character in {'"', "'", "`"}:
            quote = character
        elif character == "|":
            raise ValueError("Only filter expressions without pipelines are supported")
        elif character in "([{":
            stack.append(character)
        elif character in ")]}" and (
            not stack or stack.pop() not in {")": "([", "]": "([", "}": "{"}[character]
        ):
            raise ValueError("Filter delimiters must be balanced")
    if quote or escaped or stack or not value.strip():
        raise ValueError("Filter must contain a complete expression")
    return value


STREAM_LIMIT = 1000
STREAM_ID = re.compile(r"[0-9a-fA-F]{48}")


class StreamSummary(BaseModel):
    """Expose the native stream identifier and label."""

    id: str
    name: str


class StreamTimeRange(BaseModel):
    """Expose the rolling interval used for native stream discovery."""

    start: datetime
    end: datetime


class StreamCatalogSnapshot(BaseModel):
    """Expose the source-scoped catalogue identity and available names."""

    source_id: str
    revision: str
    streams: list[StreamSummary]
    resolved_time_range: StreamTimeRange
    complete: Literal[False]


class StreamCatalog:
    """Compile native stream IDs without requiring catalogue membership."""

    def __init__(self, source_id: str = "victorialogs") -> None:
        self.source_id = source_id
        self.revision = sha256(f"native-stream-id:v1:{source_id}".encode()).hexdigest()

    def snapshot(
        self,
        streams: tuple[StreamSummary, ...],
        resolved_time_range: tuple[datetime, datetime],
    ) -> StreamCatalogSnapshot:
        """Return current native labels with a stable selection format revision."""
        ordered = sorted(streams, key=lambda item: (item.name, item.id))
        return StreamCatalogSnapshot(
            source_id=self.source_id,
            revision=self.revision,
            streams=ordered,
            resolved_time_range=StreamTimeRange(
                start=resolved_time_range[0],
                end=resolved_time_range[1],
            ),
            complete=False,
        )

    def compile(self, query: str, ids: tuple[str, ...], revision: str | None) -> str:
        """Validate selection and compose one bounded global expression."""
        query = query if query.strip() else "*"
        if not ids:
            return query
        if revision != self.revision:
            raise SearchValidationError(
                "STREAM_CATALOG_CHANGED", "Reload the stream catalogue"
            )
        if any(STREAM_ID.fullmatch(item) is None for item in ids):
            raise SearchValidationError(
                "STREAM_SELECTION_INVALID",
                "Selected stream must be a native VictoriaLogs stream ID",
            )
        try:
            validate_filter(query)
        except ValueError:
            raise SearchValidationError(
                "UNSUPPORTED_PIPELINE_QUERY",
                "Streams require a complete filter-only query",
            ) from None
        selection = ",".join(sorted({item.lower() for item in ids}))
        compiled = f"({query}) AND (_stream_id:in({selection}))"
        if len(compiled) > 8192:
            raise SearchValidationError(
                "QUERY_TOO_LARGE", "Combined filter exceeds 8192 characters"
            )
        return compiled


def compose_widget_filter(query: str, filter_clause: str) -> str:
    """Apply a table filter after the workspace scope without changing its union."""
    if not filter_clause.strip():
        return query
    try:
        validate_filter(query)
        validate_filter(filter_clause)
    except ValueError:
        raise SearchValidationError(
            "UNSUPPORTED_PIPELINE_QUERY",
            "Widget filters require complete filter-only queries",
        ) from None
    compiled = f"({query}) AND ({filter_clause})"
    if len(compiled) > 8192:
        raise SearchValidationError(
            "QUERY_TOO_LARGE", "Combined filter exceeds 8192 characters"
        )
    return compiled
