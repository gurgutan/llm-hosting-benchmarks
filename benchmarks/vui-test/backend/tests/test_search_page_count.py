"""Verify independently loaded pages and counts at the service and HTTP seams."""

import asyncio
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from urllib.parse import parse_qs

import httpx
import pytest
from asgi_app import create_app

from modules.search.contracts import (
    AbsoluteTimeRange,
    FieldSpec,
    HitsSeries,
    HitsSpec,
    LogEvent,
    QuerySpec,
    SearchHitsRequest,
    SearchRequest,
)
from modules.search.errors import SearchError
from modules.search.schemas import SearchPageRequestInput
from modules.search.service import Search
from modules.search.victorialogs.client import VictoriaLogsClient

START = datetime(2026, 9, 30, 9, tzinfo=UTC)
END = START + timedelta(minutes=15)
ABSOLUTE = {
    "type": "absolute",
    "start": START.isoformat(),
    "end": END.isoformat(),
}


class RecordingReader:
    """Expose deterministic events and record each external operation."""

    def __init__(self, total: int = 101) -> None:
        self.total = total
        self.pages: list[QuerySpec] = []
        self.counts: list[HitsSpec] = []

    async def query_logs(self, spec: QuerySpec) -> list[LogEvent]:
        """Read the requested page from a fixed synthetic result set."""
        self.pages.append(spec)
        return [
            LogEvent({"row": row})
            for row in range(spec.offset, min(self.total, spec.offset + spec.limit))
        ]

    async def query_hits(self, spec: HitsSpec) -> HitsSeries:
        """Count the same fixed event set."""
        self.counts.append(spec)
        return HitsSeries((spec.start,), (self.total,), self.total)

    async def query_fields(self, spec: FieldSpec) -> tuple[str, ...]:
        """Avoid adding field discovery to page or count operations."""
        raise AssertionError("page and count must not issue field requests")


def test_page_finishes_while_independent_count_is_blocked() -> None:
    """Publish 100 events and a sentinel before an independent count completes."""

    async def run() -> None:
        started = asyncio.Event()
        release = asyncio.Event()

        class BlockedReader(RecordingReader):
            async def query_hits(self, spec: HitsSpec) -> HitsSeries:
                started.set()
                await release.wait()
                return await super().query_hits(spec)

        reader = BlockedReader()
        search = Search(reader, clock=lambda: END)
        count = asyncio.create_task(
            search.hits(SearchHitsRequest("*", AbsoluteTimeRange(START, END)))
        )
        try:
            await started.wait()
            page = await asyncio.wait_for(
                search.page(
                    SearchPageRequestInput(
                        query="*", time_range={"type": "relative", "duration": "15m"}
                    ).to_domain()
                ),
                timeout=0.25,
            )
            assert not count.done()
            assert len(page.logs) == 100
            assert page.has_next is True
            assert page.warnings == ()
            assert page.timings_ms.hits == 0
            assert len(reader.pages) == 1
            assert reader.pages[0].limit == 101
            assert reader.pages[0].offset == 0
            assert reader.pages[0].sort_field == "_time"
            assert reader.pages[0].sort_direction == "descending"
            release.set()
            hits = await count
            assert hits.hits.total == 101
            assert hits.resolved_time_range == page.resolved_time_range
            assert len(reader.counts) == 1
        finally:
            count.cancel()
            await asyncio.gather(count, return_exceptions=True)

    asyncio.run(run())


@pytest.mark.parametrize(("total", "has_next"), [(200, False), (201, True)])
def test_following_page_uses_one_operation_without_recount(total, has_next) -> None:
    """Use a sentinel even at a later offset without issuing hits requests."""
    reader = RecordingReader(total)
    page = asyncio.run(
        Search(reader).page(
            SearchRequest(
                "*",
                AbsoluteTimeRange(START, END),
                100,
                offset=100,
                sort_field="row",
                sort_direction="ascending",
            )
        )
    )
    assert len(page.logs) == 100
    assert page.logs[0].fields["row"] == 100
    assert page.has_next is has_next
    assert len(reader.pages) == 1
    assert reader.pages[0].limit == 101
    assert reader.pages[0].sort_field == "row"
    assert reader.pages[0].sort_direction == "ascending"
    assert reader.counts == []


def test_count_deadline_cancels_count_without_discarding_page() -> None:
    """Turn a count deadline into a real error while retaining useful events."""

    async def run() -> None:
        cancelled = asyncio.Event()

        class SlowReader(RecordingReader):
            async def query_hits(self, spec: HitsSpec) -> HitsSeries:
                self.counts.append(spec)
                try:
                    await asyncio.Event().wait()
                finally:
                    cancelled.set()
                raise AssertionError("count should be cancelled at its deadline")

        reader = SlowReader()
        search = Search(reader, count_overall_timeout_seconds=0.01)
        count = asyncio.create_task(
            search.hits(SearchHitsRequest("*", AbsoluteTimeRange(START, END)))
        )
        page = await search.page(SearchRequest("*", AbsoluteTimeRange(START, END), 100))
        with pytest.raises(SearchError) as error:
            await count
        assert error.value.code == "SEARCH_TIMEOUT"
        assert error.value.retryable is True
        assert cancelled.is_set()
        assert len(page.logs) == 100
        assert len(reader.pages) == len(reader.counts) == 1
        assert reader.counts[0].deadline is not None

    asyncio.run(run())


def test_count_deadline_includes_client_queue_and_releases_waiter() -> None:
    """Expire a queued count before it contacts upstream and free its queue slot."""

    async def run() -> None:
        started = asyncio.Event()
        release = asyncio.Event()
        calls: list[str] = []

        async def respond(request: httpx.Request) -> httpx.Response:
            calls.append(request.url.path)
            if request.url.path.endswith("/query"):
                started.set()
                await release.wait()
                return httpx.Response(200, content=b'{"_msg":"ready"}\n')
            return httpx.Response(200, json={"hits": []})

        async with httpx.AsyncClient(
            base_url="http://synthetic", transport=httpx.MockTransport(respond)
        ) as upstream:
            adapter = VictoriaLogsClient(upstream, max_concurrent=1, max_queued=2)
            search = Search(adapter, count_overall_timeout_seconds=0.02)
            page_task = asyncio.create_task(
                search.page(SearchRequest("*", AbsoluteTimeRange(START, END), 100))
            )
            try:
                await started.wait()
                with pytest.raises(SearchError) as error:
                    await search.hits(
                        SearchHitsRequest("*", AbsoluteTimeRange(START, END))
                    )
                assert error.value.code == "SEARCH_TIMEOUT"
                assert calls == ["/select/logsql/query"]
                assert adapter._waiting == 0
                release.set()
                page = await page_task
                assert page.logs[0].fields["_msg"] == "ready"
                hits = await search.hits(
                    SearchHitsRequest("*", AbsoluteTimeRange(START, END))
                )
                assert hits.hits.total == 0
                assert calls == ["/select/logsql/query", "/select/logsql/hits"]
            finally:
                page_task.cancel()
                await asyncio.gather(page_task, return_exceptions=True)

    asyncio.run(run())


def test_http_page_count_and_next_page_issue_exactly_three_upstream_calls() -> None:
    """Prove the separate public contracts retain bounds and avoid recounts."""

    async def run() -> None:
        calls: list[tuple[str, dict[str, list[str]]]] = []

        def respond(request: httpx.Request) -> httpx.Response:
            form = parse_qs(request.content.decode())
            calls.append((request.url.path, form))
            if request.url.path.endswith("/hits"):
                return httpx.Response(
                    200,
                    json={
                        "hits": [
                            {
                                "timestamps": [START.isoformat()],
                                "values": [101],
                                "total": 101,
                            }
                        ]
                    },
                )
            return httpx.Response(
                200,
                content="".join(json.dumps({"row": row}) + "\n" for row in range(101)),
            )

        async with httpx.AsyncClient(
            base_url="http://synthetic", transport=httpx.MockTransport(respond)
        ) as upstream:
            search = Search(
                VictoriaLogsClient(upstream),
                clock=lambda: END,
                count_overall_timeout_seconds=0.5,
            )
            async with httpx.AsyncClient(
                base_url="http://test",
                transport=httpx.ASGITransport(app=create_app(search)),
            ) as client:
                body = {"query": "service:=api", "filter_clause": "level:=error"}
                response = await client.post(
                    "/api/v1/search/page",
                    json={
                        **body,
                        "time_range": {"type": "relative", "duration": "15m"},
                    },
                )
                assert response.status_code == 200, response.text
                page = response.json()
                assert len(page["logs"]) == 100
                assert page["has_next"] is True
                assert "hits" not in page and "total_count" not in page
                assert page["warnings"] == []
                absolute = {"type": "absolute", **page["resolved_time_range"]}
                count = await client.post(
                    "/api/v1/search/hits", json={**body, "time_range": absolute}
                )
                assert count.status_code == 200, count.text
                hits = count.json()
                assert hits["hits"]["total"] == 101
                assert hits["timings_ms"]["logs"] == 0
                assert hits["resolved_time_range"] == page["resolved_time_range"]
                assert hits["source_id"] == page["source_id"]
                next_page = await client.post(
                    "/api/v1/search/page",
                    json={**body, "time_range": absolute, "offset": 100},
                )
                assert next_page.status_code == 200
        assert [path for path, _ in calls] == [
            "/select/logsql/query",
            "/select/logsql/hits",
            "/select/logsql/query",
        ]
        assert calls[0][1]["limit"] == ["101"]
        assert calls[0][1]["query"] == [
            '(service:=api) AND (level:=error) | sort by ("_time" desc) offset 0 limit 101'
        ]
        assert calls[2][1]["query"][0].endswith("offset 100 limit 101")
        for _, form in calls:
            assert form["start"] == ["2026-09-30T09:00:00Z"]
            assert form["end"] == ["2026-09-30T09:15:00Z"]
        assert (
            "_time:[2026-09-30T09:00:00Z,2026-09-30T09:15:00Z)"
            in calls[1][1]["query"][0]
        )
        assert 0 < float(calls[1][1]["timeout"][0][:-1]) <= 0.5

    asyncio.run(run())


@pytest.mark.parametrize("suffix", ["page", "hits"])
@pytest.mark.parametrize("code", ["UPSTREAM_TIMEOUT", "UPSTREAM_PROTOCOL_ERROR"])
def test_independent_failures_are_http_errors_without_zero_placeholder(
    suffix, code
) -> None:
    """Report source failures at their operation instead of returning a false zero."""

    class FailingReader(RecordingReader):
        async def query_logs(self, spec: QuerySpec) -> list[LogEvent]:
            raise SearchError(code, "Synthetic source failure", True)

        async def query_hits(self, spec: HitsSpec) -> HitsSeries:
            raise SearchError(code, "Synthetic source failure", True)

    async def run() -> None:
        async with httpx.AsyncClient(
            base_url="http://test",
            transport=httpx.ASGITransport(app=create_app(Search(FailingReader()))),
        ) as client:
            response = await client.post(
                f"/api/v1/search/{suffix}",
                json={"query": "*", "time_range": ABSOLUTE},
            )
        assert response.status_code == 503
        assert response.json()["error_details"]["code"] == code
        assert "hits" not in response.json()

    asyncio.run(run())


@pytest.mark.parametrize("suffix", ["page", "hits"])
@pytest.mark.parametrize(
    ("time_range", "code"),
    [
        (None, "QUERY_RANGE_INVALID"),
        ({"type": "absolute", "start": "bad", "end": "bad"}, "QUERY_RANGE_INVALID"),
        (
            {"type": "absolute", "start": END.isoformat(), "end": START.isoformat()},
            "QUERY_RANGE_INVALID",
        ),
        (
            {
                "type": "absolute",
                "start": START.isoformat(),
                "end": (START + timedelta(hours=97)).isoformat(),
            },
            "QUERY_RANGE_EXCEEDED",
        ),
    ],
)
def test_independent_operations_reject_bad_ranges_without_upstream(
    suffix, time_range, code
) -> None:
    """Preserve REQ-44 validation on both new HTTP operations."""

    async def run() -> None:
        reader = RecordingReader()
        async with httpx.AsyncClient(
            base_url="http://test",
            transport=httpx.ASGITransport(app=create_app(Search(reader))),
        ) as client:
            body = {"query": "*"}
            if time_range is not None:
                body["time_range"] = time_range
            response = await client.post(f"/api/v1/search/{suffix}", json=body)
        assert response.status_code == 400
        assert response.json()["error_details"]["code"] == code
        assert reader.pages == reader.counts == []

    asyncio.run(run())


def test_hits_rejects_relative_range_before_any_upstream_call() -> None:
    """Prevent count from resolving a different moving window than its page."""

    async def run() -> None:
        reader = RecordingReader()
        async with httpx.AsyncClient(
            base_url="http://test",
            transport=httpx.ASGITransport(app=create_app(Search(reader))),
        ) as client:
            response = await client.post(
                "/api/v1/search/hits",
                json={
                    "query": "*",
                    "time_range": {"type": "relative", "duration": "15m"},
                },
            )
        assert response.status_code == 400
        assert response.json()["error_details"]["code"] == "QUERY_RANGE_INVALID"
        assert reader.pages == reader.counts == []

    asyncio.run(run())


def test_openapi_documents_distinct_page_and_absolute_count_contracts() -> None:
    """Keep public operation names and payload shapes available to clients."""
    schema = json.loads(
        (Path(__file__).parents[2] / "docs/generated/openapi.json").read_text()
    )
    components = schema["components"]["schemas"]
    assert schema["paths"]["/api/v1/search/page"]["post"]["operationId"] == "searchPage"
    assert schema["paths"]["/api/v1/search/hits"]["post"]["operationId"] == "searchHits"
    assert components["SearchPageRequestInput"]["properties"]["limit"]["default"] == 100
    assert components["SearchPageRequestInput"]["properties"]["offset"]["default"] == 0
    assert components["SearchHitsRequestInput"]["properties"]["time_range"] == {
        "$ref": "#/components/schemas/AbsoluteTimeRangeInput"
    }
    assert "hits" not in components["SearchPageSnapshotOutput"]["properties"]
    assert "total_count" not in components["SearchPageSnapshotOutput"]["properties"]
    assert "warnings" not in components["SearchHitsSnapshotOutput"]["properties"]


@pytest.mark.parametrize("budget", [0, -1, float("inf"), float("nan")])
def test_count_budget_must_be_positive_and_finite(budget) -> None:
    """Keep count cancellation mandatory in directly constructed services."""
    with pytest.raises(ValueError, match="count_overall_timeout_seconds"):
        Search(RecordingReader(), count_overall_timeout_seconds=budget)
