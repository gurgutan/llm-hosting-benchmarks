"""Exercise native stream selection at the HTTP and source seams."""

import asyncio
from datetime import datetime

import httpx
import pytest
from asgi_app import create_app

from modules.search.contracts import (
    AggregateQuerySpec,
    FieldSpec,
    FieldValue,
    FieldValueSpec,
    HitsSeries,
    HitsSpec,
    LogEvent,
    QuerySpec,
)
from modules.search.errors import SearchError
from modules.search.service import Search
from modules.search.streams import StreamCatalog, StreamSummary

API = "0" * 47 + "1"
PROD = "0" * 47 + "2"


def catalog() -> StreamCatalog:
    """Build a source-scoped native selection compiler."""
    return StreamCatalog()


class RecordingSource:
    """Record the queries reaching every source operation."""

    def __init__(self) -> None:
        self.queries: list[str] = []

    async def query_streams(self, timeout_seconds: int) -> tuple[StreamSummary, ...]:
        return (StreamSummary(id=API, name='{app="api"}'),)

    async def query_logs(self, spec: QuerySpec) -> list[LogEvent]:
        self.queries.append(spec.query)
        return []

    async def query_hits(self, spec: HitsSpec) -> HitsSeries:
        self.queries.append(spec.query)
        return HitsSeries((), (), 0)

    async def query_fields(self, spec: FieldSpec) -> tuple[str, ...]:
        self.queries.append(spec.query)
        return ()

    async def query_field_values(self, spec: FieldValueSpec) -> tuple[FieldValue, ...]:
        self.queries.append(spec.query)
        return ()

    async def query_aggregate(self, spec: AggregateQuerySpec) -> list[dict[str, str]]:
        self.queries.append(spec.query)
        return []


def test_streams_filter_every_operation_without_fanout() -> None:
    """Share one union across messages, hits, discovery, context and aggregates."""

    async def run() -> None:
        streams, source = catalog(), RecordingSource()
        transport = httpx.ASGITransport(app=create_app(Search(source)))
        async with httpx.AsyncClient(
            transport=transport, base_url="http://test"
        ) as client:
            response = await client.get("/api/v1/streams")
            payload = response.json()
            assert payload["streams"] == [{"id": API, "name": '{app="api"}'}]
            assert payload["complete"] is False
            start = datetime.fromisoformat(payload["resolved_time_range"]["start"])
            end = datetime.fromisoformat(payload["resolved_time_range"]["end"])
            assert (end - start).total_seconds() == 345600
            assert "filter" not in response.text
            common = {
                "query": "",
                "stream_ids": [PROD, API, API],
                "stream_revision": streams.revision,
            }
            interval = {"time_range": {"type": "relative", "duration": "5m"}}
            requests = [
                ("", interval),
                ("/page", interval),
                (
                    "/hits",
                    {
                        "time_range": {
                            "type": "absolute",
                            "start": "2026-09-05T09:55:00Z",
                            "end": "2026-09-05T10:00:00Z",
                        }
                    },
                ),
                ("/fields", interval),
                ("/field-values", {**interval, "field": "app"}),
                ("/context", {"event_time": "2026-09-05T10:00:00Z"}),
                (
                    "/aggregate",
                    {
                        **interval,
                        "widgets": [
                            {
                                "widget_id": "count",
                                "data": {
                                    "metrics": [{"id": "count", "aggregator": "count"}],
                                    "groupings": [],
                                    "sort": [],
                                    "row_limit": 1,
                                },
                            }
                        ],
                    },
                ),
            ]
            for suffix, extra in requests:
                result = await client.post(
                    f"/api/v1/search{suffix}", json={**common, **extra}
                )
                assert result.status_code == 200, result.text
        assert len(source.queries) == 8
        assert all(
            f"(*) AND (_stream_id:in({API},{PROD}))" in q for q in source.queries
        )

    asyncio.run(run())


@pytest.mark.parametrize(
    ("ids", "revision", "query", "code"),
    [
        ([API], None, "*", "STREAM_CATALOG_CHANGED"),
        ([API], "old", "*", "STREAM_CATALOG_CHANGED"),
        (["missing"], "current", "*", "STREAM_SELECTION_INVALID"),
        ([API], "current", "* | limit 1", "UNSUPPORTED_PIPELINE_QUERY"),
        ([API], "current", "x" * 8192, "QUERY_TOO_LARGE"),
    ],
)
@pytest.mark.parametrize("suffix", ["", "/page", "/hits"])
def test_invalid_selection_never_contacts_source(
    ids, revision, query, code, suffix
) -> None:
    """Reject incompatible selections before starting any upstream work."""

    async def run() -> None:
        streams, source = catalog(), RecordingSource()
        transport = httpx.ASGITransport(app=create_app(Search(source)))
        async with httpx.AsyncClient(
            transport=transport, base_url="http://test"
        ) as client:
            result = await client.post(
                f"/api/v1/search{suffix}",
                json={
                    "query": query,
                    "stream_ids": ids,
                    "stream_revision": streams.revision
                    if revision == "current"
                    else revision,
                    "time_range": {
                        "type": "absolute",
                        "start": "2026-09-05T09:55:00Z",
                        "end": "2026-09-05T10:00:00Z",
                    },
                },
            )
        assert result.status_code == 400
        assert result.json()["error_details"]["code"] == code
        assert source.queries == []

    asyncio.run(run())


def test_catalogue_revision_and_size_bound() -> None:
    """Allow many short filters and preserve stable semantic revisions."""
    streams = catalog()
    assert streams.revision == StreamCatalog().revision
    assert streams.revision != StreamCatalog("another-source").revision
    assert streams.compile("* | limit 1", (), None) == "* | limit 1"
    assert streams.compile('"a|b"', (API,), streams.revision)
    assert streams.compile("duration:range[1,10)", (API,), streams.revision)
    with pytest.raises(SearchError):
        streams.compile("x" * 8192, (API,), streams.revision)


@pytest.mark.parametrize("suffix", ["", "/page", "/hits"])
def test_table_filter_combines_with_stream_union(suffix) -> None:
    """Apply a table predicate to both its messages and hit requests."""

    async def run() -> None:
        streams, source = catalog(), RecordingSource()
        transport = httpx.ASGITransport(app=create_app(Search(source)))
        async with httpx.AsyncClient(
            transport=transport, base_url="http://test"
        ) as client:
            result = await client.post(
                f"/api/v1/search{suffix}",
                json={
                    "query": "*",
                    "stream_ids": [API, PROD],
                    "stream_revision": streams.revision,
                    "filter_clause": "level:=error",
                    "time_range": {
                        "type": "absolute",
                        "start": "2026-09-05T09:55:00Z",
                        "end": "2026-09-05T10:00:00Z",
                    },
                },
            )
        assert result.status_code == 200
        assert source.queries == [
            f"((*) AND (_stream_id:in({API},{PROD}))) AND (level:=error)",
        ] * (1 if suffix else 2)

    asyncio.run(run())
