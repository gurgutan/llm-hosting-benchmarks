"""Verify bounded upstream pagination and preserved export/context behavior."""

import asyncio
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Literal
from urllib.parse import parse_qs

import httpx
import pytest
from asgi_app import create_app

from modules.search.contracts import (
    HitsSeries,
    HitsSpec,
    LogEvent,
    QuerySpec,
    RelativeTimeRange,
    SearchRequest,
)
from modules.search.errors import SearchError
from modules.search.schemas import SearchPageRequestInput, SearchRequestInput
from modules.search.service import Search
from modules.search.victorialogs.client import VictoriaLogsClient


class PagedReader:
    """Return synthetic upstream pages and optional count failures."""

    def __init__(self, total: int, fail_hits: bool) -> None:
        self.total = total
        self.fail_hits = fail_hits
        self.spec: QuerySpec | None = None
        self.logs_calls = 0
        self.hits_calls = 0

    async def query_logs(self, spec: QuerySpec) -> list[LogEvent]:
        """Read only the requested page."""
        self.logs_calls += 1
        self.spec = spec
        return [
            LogEvent({"row": i})
            for i in range(spec.offset, min(self.total, spec.offset + spec.limit))
        ]

    async def query_hits(self, spec: HitsSpec) -> HitsSeries:
        """Return matching count or model recoverable upstream failure."""
        self.hits_calls += 1
        if self.fail_hits:
            raise SearchError("UPSTREAM_TIMEOUT", "Count failed", True)
        return HitsSeries((), (), self.total)

    async def query_fields(self, spec: object) -> tuple[str, ...]:
        """Return no field suggestions."""
        return ()


@pytest.mark.parametrize(("total", "has_next"), [(1200, False), (1201, True)])
@pytest.mark.parametrize("fail_hits", [False, True])
def test_pages_beyond_legacy_limit(total: int, has_next: bool, fail_hits: bool) -> None:
    """Fetch a sentinel row and retain navigation when count fails."""
    reader = PagedReader(total, fail_hits)
    result = asyncio.run(
        Search(reader).execute(
            SearchRequest(
                "*",
                RelativeTimeRange(timedelta(minutes=15)),
                100,
                offset=1100,
                sort_field="row",
                sort_direction="ascending",
            )
        )
    )
    assert len(result.logs) == 100
    assert result.logs[0].fields["row"] == 1100
    assert result.has_next is has_next
    assert result.total_count == (None if fail_hits else total)
    assert reader.spec is not None
    assert reader.spec.limit == 101
    assert reader.spec.sort_field == "row"


def test_adapter_compiles_global_sort_and_offset() -> None:
    """Quote the sort field and apply pagination to globally sorted logs."""

    async def run() -> None:
        def handler(request: httpx.Request) -> httpx.Response:
            body = parse_qs(request.content.decode())
            assert body["query"] == ['* | sort by ("a\\"b" asc) offset 1100 limit 101']
            assert body["limit"] == ["101"]
            return httpx.Response(200, content=b'{"_msg":"page"}\n')

        async with httpx.AsyncClient(
            base_url="https://upstream.test", transport=httpx.MockTransport(handler)
        ) as client:
            adapter = VictoriaLogsClient(client, max_response_bytes=1024)
            now = datetime.now(UTC)
            await adapter.query_logs(
                QuerySpec(
                    "*",
                    now - timedelta(seconds=1),
                    now,
                    101,
                    8,
                    1100,
                    'a"b',
                    "ascending",
                )
            )

    asyncio.run(run())


def test_transport_rejects_negative_offset() -> None:
    """Reject malformed offsets at the public boundary."""
    with pytest.raises(ValueError):
        SearchRequestInput(
            query="*", time_range={"type": "relative", "duration": "15m"}, offset=-1
        )


@pytest.mark.parametrize(
    ("total", "rows", "has_next"),
    [(9950, 50, False), (10000, 100, False), (10001, 100, True)],
)
@pytest.mark.parametrize("fail_hits", [False, True])
@pytest.mark.parametrize("sort_direction", ["ascending", "descending"])
def test_last_allowed_page_retains_end_detection(
    total: int,
    rows: int,
    has_next: bool,
    fail_hits: bool,
    sort_direction: Literal["ascending", "descending"],
) -> None:
    """Keep end-of-results semantics independent from the technical depth cap."""
    reader = PagedReader(total, fail_hits)
    snapshot = asyncio.run(
        Search(reader).execute(
            SearchRequest(
                "*",
                RelativeTimeRange(timedelta(minutes=15)),
                100,
                offset=9900,
                sort_field="row",
                sort_direction=sort_direction,
            )
        )
    )
    assert len(snapshot.logs) == rows
    assert snapshot.logs[0].fields["row"] == 9900
    assert snapshot.has_next is has_next
    assert snapshot.total_count == (None if fail_hits else total)
    assert reader.spec is not None
    assert reader.spec.offset == 9900
    assert reader.spec.sort_direction == sort_direction


@pytest.mark.parametrize("offset", [9901, 10000, 1000000])
@pytest.mark.parametrize("operation", ["execute", "page"])
def test_service_rejects_excessive_offset_without_source_calls(
    offset: int, operation: str
) -> None:
    """Protect application callers as well as the public HTTP boundary."""
    reader = PagedReader(20000, False)
    search = Search(reader)
    request = SearchRequest(
        "*", RelativeTimeRange(timedelta(minutes=15)), 100, offset=offset
    )
    with pytest.raises(SearchError) as failure:
        asyncio.run(
            search.execute(request) if operation == "execute" else search.page(request)
        )
    assert failure.value.code == "PAGE_OFFSET_EXCEEDED"
    assert failure.value.retryable is False
    assert reader.spec is None
    assert reader.logs_calls == 0
    assert reader.hits_calls == 0


@pytest.mark.parametrize("cap", [0, 200, 9900])
@pytest.mark.parametrize("path", ["/api/v1/search", "/api/v1/search/page"])
@pytest.mark.parametrize("sort_direction", ["ascending", "descending"])
def test_http_offset_cap_is_authoritative(
    cap: int, path: str, sort_direction: Literal["ascending", "descending"]
) -> None:
    """Advertise configured depth and reject forged offsets before all upstream work."""
    reader = PagedReader(20000, False)

    async def run() -> None:
        transport = httpx.ASGITransport(
            app=create_app(
                search=Search(
                    reader, max_page_offset=cap, count_overall_timeout_seconds=2.5
                )
            )
        )
        async with httpx.AsyncClient(
            transport=transport, base_url="http://test"
        ) as client:
            catalog = await client.get("/api/v1/sources")
            assert catalog.json()["query_limits"] == {
                "max_page_offset": cap,
                "max_aggregation_buckets": 1000,
                "aggregate_max_series": 100,
                "aggregate_max_groups": 2000,
                "heavy_aggregate_max_range_seconds": 3600,
                "heavy_aggregate_max_concurrent": 1,
                "heavy_aggregate_max_queued": 4,
                "max_range_seconds": 345600,
                "search_deadline_seconds": 10,
                "count_deadline_seconds": 2.5,
                "aggregate_deadline_seconds": 8,
            }
            payload = {
                "query": "*",
                "filter_clause": "level:info",
                "time_range": {"type": "relative", "duration": "15m"},
                "limit": 100,
                "offset": cap + 1,
                "sort_field": "row",
                "sort_direction": sort_direction,
            }
            rejected = await client.post(path, json=payload)
            assert rejected.status_code == 400
            assert rejected.json()["error_details"] == {
                "code": "PAGE_OFFSET_EXCEEDED",
                "retryable": False,
            }
            assert reader.spec is None
            assert reader.logs_calls == 0
            assert reader.hits_calls == 0
            allowed = await client.post(path, json={**payload, "offset": cap})
            assert allowed.status_code == 200
            assert len(allowed.json()["logs"]) == 100
            assert allowed.json()["logs"][0]["row"] == cap
            assert allowed.json()["has_next"] is True
            assert reader.spec is not None
            assert reader.spec.offset == cap
            assert reader.spec.limit == 101
            assert reader.spec.sort_field == "row"
            assert reader.spec.sort_direction == sort_direction
            assert reader.logs_calls == 1
            assert reader.hits_calls == (0 if path.endswith("/page") else 1)
            if path.endswith("/page"):
                assert "hits" not in allowed.json()
                assert "total_count" not in allowed.json()

    asyncio.run(run())


@pytest.mark.parametrize(
    ("total", "rows", "has_next"),
    [(9950, 50, False), (10000, 100, False), (10001, 100, True)],
)
@pytest.mark.parametrize("sort_direction", ["ascending", "descending"])
def test_http_page_at_cap_keeps_sentinel_without_count(
    total: int,
    rows: int,
    has_next: bool,
    sort_direction: Literal["ascending", "descending"],
) -> None:
    """Distinguish the real end from the cap without invoking independent count."""
    reader = PagedReader(total, True)

    async def run() -> None:
        transport = httpx.ASGITransport(app=create_app(search=Search(reader)))
        async with httpx.AsyncClient(
            transport=transport, base_url="http://test"
        ) as client:
            response = await client.post(
                "/api/v1/search/page",
                json={
                    "query": "*",
                    "time_range": {"type": "relative", "duration": "15m"},
                    "offset": 9900,
                    "limit": 100,
                    "sort_field": "row",
                    "sort_direction": sort_direction,
                },
            )
        assert response.status_code == 200
        page = response.json()
        assert len(page["logs"]) == rows
        assert page["logs"][0]["row"] == 9900
        assert page["has_next"] is has_next
        assert "hits" not in page
        assert "total_count" not in page
        assert page["warnings"] == []
        assert page["timings_ms"]["hits"] == 0
        assert reader.logs_calls == 1
        assert reader.hits_calls == 0
        assert reader.spec is not None
        assert reader.spec.offset == 9900
        assert reader.spec.limit == 101
        assert reader.spec.sort_direction == sort_direction

    asyncio.run(run())


def test_export_and_context_work_with_zero_offset_cap() -> None:
    """Retain both broad export and event context even under a page-one policy."""
    reader = PagedReader(10001, True)

    async def run() -> None:
        transport = httpx.ASGITransport(
            app=create_app(search=Search(reader, max_page_offset=0))
        )
        async with httpx.AsyncClient(
            transport=transport, base_url="http://test"
        ) as client:
            exported = await client.post(
                "/api/v1/search",
                json={
                    "query": "*",
                    "time_range": {"type": "relative", "duration": "15m"},
                    "offset": 0,
                    "limit": 10000,
                },
            )
            assert exported.status_code == 200
            assert len(exported.json()["logs"]) == 10000
            assert exported.json()["has_next"] is True
            assert exported.json()["total_count"] is None
            context = await client.post(
                "/api/v1/search/context",
                json={
                    "query": "*",
                    "event_time": "2026-10-01T10:00:00Z",
                    "limit": 1000,
                },
            )
            assert context.status_code == 200
            assert len(context.json()["logs"]) == 1000
            assert context.json()["resolved_time_range"] == {
                "start": "2026-10-01T09:59:55Z",
                "end": "2026-10-01T10:00:05Z",
            }
            assert reader.hits_calls == 1
            assert reader.logs_calls == 2

    asyncio.run(run())


def test_documented_pagination_policy_matches_runtime() -> None:
    """Keep the advertised policy and configurable HTTP validation documented."""
    path = Path(__file__).resolve().parents[2] / "docs/generated/openapi.json"
    schemas = json.loads(path.read_text())["components"]["schemas"]
    for model in (SearchRequestInput, SearchPageRequestInput):
        documented = schemas[model.__name__]["properties"]["offset"]
        assert documented == model.model_json_schema()["properties"]["offset"]
        assert "query_limits.max_page_offset" in documented["description"]
        assert "PAGE_OFFSET_EXCEEDED" in documented["description"]
    limits = schemas["QueryLimitsOutput"]
    assert "max_page_offset" in limits["required"]
    assert "count_deadline_seconds" in limits["required"]
    assert (
        limits["properties"]["max_page_offset"]["default"]
        == Search(PagedReader(0, False)).query_limits["max_page_offset"]
    )
    assert limits["properties"]["max_page_offset"]["minimum"] == 0
    assert (
        limits["properties"]["count_deadline_seconds"]["default"]
        == Search(PagedReader(0, False)).query_limits["count_deadline_seconds"]
    )


@pytest.mark.parametrize("cap", [-1, 1.5, True])
def test_search_rejects_invalid_page_offset_policy(cap: int) -> None:
    """Prevent internal callers from configuring an unlimited or fractional cap."""
    with pytest.raises(ValueError, match="non-negative integer"):
        Search(PagedReader(0, False), max_page_offset=cap)
