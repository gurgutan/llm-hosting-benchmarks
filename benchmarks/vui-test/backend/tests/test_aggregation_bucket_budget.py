"""Verify complete UTC time ranges under the server-owned bucket budget."""

import asyncio
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from urllib.parse import parse_qs

import httpx
import pytest
from asgi_app import create_app
from test_aggregation_search import AggregateOnlyVictoriaLogs

from modules.search.aggregation.compiler import compile_aggregation
from modules.search.aggregation.contracts import (
    AggregationRequest,
    AggregationSpec,
    GroupingSpec,
    MetricSpec,
)
from modules.search.aggregation.intervals import resolve_grouping_interval
from modules.search.contracts import (
    AbsoluteTimeRange,
    AggregateBatchRequest,
    ResolvedTimeRange,
)
from modules.search.errors import SearchError
from modules.search.registry import SearchRegistry
from modules.search.service import Search
from modules.search.victorialogs.client import VictoriaLogsClient
from vui.settings import _configured_positive_int

EPOCH = datetime(1970, 1, 1, tzinfo=UTC)


def _range(start: str, end: str) -> ResolvedTimeRange:
    return ResolvedTimeRange(datetime.fromisoformat(start), datetime.fromisoformat(end))


@pytest.mark.parametrize(
    ("start", "end", "maximum", "step", "buckets", "reason"),
    [
        ("00:00:00", "00:16:40", 1000, "1s", 1000, None),
        ("00:00:00.000001", "00:16:40", 1000, "1s", 1000, None),
        ("00:00:00.000001", "00:16:40.000001", 1000, "2s", 501, "bucket_budget"),
        ("00:00:00", "00:16:40.000001", 1000, "2s", 501, "bucket_budget"),
        ("23:59:59.999999", "00:00:00.000001", 1, "2d", 1, "bucket_budget"),
    ],
)
def test_exact_utc_alignment_includes_both_partial_edges(
    start, end, maximum, step, buckets, reason
) -> None:
    """Distinguish exactly aligned end from one microsecond after that boundary."""
    day = "2026-09-08"
    end_day = "2026-09-09" if start.startswith("23:") else day
    result = resolve_grouping_interval(
        GroupingSpec("time", "time", "_time", "1s"),
        _range(f"{day}T{start}+00:00", f"{end_day}T{end}+00:00"),
        maximum,
    )
    assert (
        result.resolved_interval,
        result.bucket_count,
        result.resolution_reason,
    ) == (step, buckets, reason)


def test_bucket_alignment_is_utc_even_with_offset_boundaries() -> None:
    """Treat UTC-equivalent intervals identically rather than using local midnight."""
    local = _range(
        "2026-09-08T04:00:00.000001+04:00", "2026-09-08T04:16:40.000001+04:00"
    )
    utc = _range("2026-09-08T00:00:00.000001Z", "2026-09-08T00:16:40.000001Z")
    group = GroupingSpec("time", "time", "_time", "1s")
    assert resolve_grouping_interval(group, local, 1000) == resolve_grouping_interval(
        group, utc, 1000
    )


@pytest.mark.parametrize("maximum", [1000, 10_000])
def test_auto_retains_previous_resolution_below_budget(maximum: int) -> None:
    """A higher budget must not refine the established roughly hundred-bucket auto step."""
    result = resolve_grouping_interval(
        GroupingSpec("time", "time", "_time", "auto"),
        _range("2026-09-08T00:00:00Z", "2026-09-08T01:40:00Z"),
        maximum,
    )
    assert result.requested_interval == "auto"
    assert result.resolved_interval == "1m"
    assert result.bucket_count == 100
    assert result.resolution_reason == "auto"


def test_auto_coarsens_under_a_smaller_server_budget() -> None:
    """Apply the same aligned cap after the ordinary automatic resolution."""
    result = resolve_grouping_interval(
        GroupingSpec("time", "time", "_time", "auto"),
        _range("2026-09-08T00:00:00.000001Z", "2026-09-08T01:40:00.000001Z"),
        100,
    )
    assert result.resolved_interval == "2m"
    assert result.bucket_count == 51
    assert result.resolution_reason == "bucket_budget"


@pytest.mark.parametrize("time_first", [True, False])
@pytest.mark.parametrize("requested", ["1s", "auto"])
def test_compiler_coarsens_both_positions_with_group_limit(
    time_first, requested
) -> None:
    """Keep time coverage and field identity in either grouping order."""
    groups = (
        GroupingSpec("time", "time", "_time", requested),
        GroupingSpec("service", "field", "service", None),
    )
    if not time_first:
        groups = tuple(reversed(groups))
    request = AggregationRequest(
        "widget",
        "",
        AggregationSpec(groups, (MetricSpec("count", "count", None, None),), (), 1),
    )
    compiled = compile_aggregation(
        "*",
        request,
        _range("2026-09-08T00:00:00.000001Z", "2026-09-08T01:40:00.000001Z"),
        100,
    )
    assert "_time:2m" in compiled.query
    assert compiled.query.endswith("limit 2001")
    assert compiled.row_limit is None and compiled.fetch_limit == 2001
    assert compiled.time_intervals[0].requested_interval == requested
    assert request.data.groupings[0 if time_first else 1].interval == requested


@pytest.mark.parametrize("maximum", [1, 2, 17, 1000])
@pytest.mark.parametrize("start_seconds", [-100000, 0, 100000])
def test_large_ranges_resolve_to_a_finite_interval_without_cutting_edges(
    maximum, start_seconds
) -> None:
    """Exercise the bounded day-step search on either side of Unix epoch."""
    start = EPOCH + timedelta(seconds=start_seconds)
    end = start + timedelta(days=100)
    group = GroupingSpec("time", "time", "_time", "1s")
    if maximum == 1 and start < EPOCH < end:
        with pytest.raises(SearchError, match="at least two"):
            resolve_grouping_interval(group, ResolvedTimeRange(start, end), maximum)
        return
    result = resolve_grouping_interval(group, ResolvedTimeRange(start, end), maximum)
    assert 1 <= result.bucket_count <= maximum
    assert result.resolution_reason == "bucket_budget"


@pytest.mark.parametrize("value", [0, -1, True, 1.5, float("nan"), float("inf"), None])
def test_service_rejects_invalid_bucket_budgets(value) -> None:
    """The budget cannot be disabled or rounded by direct service construction."""
    with pytest.raises(ValueError, match="positive integer"):
        Search(AggregateOnlyVictoriaLogs(), max_aggregation_buckets=value)


@pytest.mark.parametrize(
    "value", ["", "None", "garbage", "nan", "inf", "0", "-1", "1.5"]
)
def test_environment_rejects_invalid_bucket_budgets(monkeypatch, value) -> None:
    """Empty and non-finite values must fail startup rather than disable protection."""
    monkeypatch.setenv("VUI_MAX_AGGREGATION_BUCKETS", value)
    with pytest.raises(ValueError, match="positive"):
        _configured_positive_int("VUI_MAX_AGGREGATION_BUCKETS", 1000)


def test_registry_default_budget_and_documented_contract() -> None:
    """Keep the empty registry and documented capability aligned with Search."""
    assert SearchRegistry(()).query_limits["max_aggregation_buckets"] == 1000
    root = Path(__file__).resolve().parents[2]
    components = json.loads((root / "docs/generated/openapi.json").read_text())[
        "components"
    ]["schemas"]
    assert (
        components["QueryLimitsOutput"]["properties"]["max_aggregation_buckets"][
            "default"
        ]
        == 1000
    )
    assert components["AggregationReadyOutput"]["properties"]["time_intervals"][
        "items"
    ] == {"$ref": "#/components/schemas/TimeIntervalResolutionOutput"}


def test_equivalent_compiled_steps_keep_each_widgets_requested_resolution() -> None:
    """Deduplicated upstream queries must not leak the first widget's interval metadata."""

    async def run() -> None:
        adapter = AggregateOnlyVictoriaLogs()
        resolved = _range("2026-09-08T00:00:00Z", "2026-09-08T01:00:00Z")
        snapshot = await Search(adapter, max_aggregation_buckets=12).aggregate(
            AggregateBatchRequest(
                query="*",
                time_range=AbsoluteTimeRange(resolved.start, resolved.end),
                widgets=tuple(
                    AggregationRequest(
                        interval,
                        "",
                        AggregationSpec(
                            (GroupingSpec("time", "time", "_time", interval),),
                            (MetricSpec("count", "count", None, None),),
                            (),
                            None,
                        ),
                    )
                    for interval in ("10s", "auto", "5m")
                ),
            )
        )
        assert len(adapter.aggregate_specs) == 1
        for index, requested in enumerate(("10s", "auto", "5m")):
            result = snapshot.results[index]
            assert result.status == "ready"
            interval = result.time_intervals[0]
            assert interval.requested_interval == requested
            assert interval.resolved_interval == "5m"
            assert interval.resolution_reason == (
                None if requested == "5m" else "bucket_budget"
            )

    asyncio.run(run())


@pytest.mark.parametrize("time_first", [True, False])
@pytest.mark.parametrize("requested", ["1s", "auto"])
@pytest.mark.parametrize(
    "query",
    [
        'service:in("a","b")',
        'service:in("a","b") # trailing comment',
        '# leading comment\nservice:in("a","b")',
    ],
)
def test_http_and_streaming_adapter_keep_full_range_and_return_resolution(
    time_first, requested, query
) -> None:
    """Exercise public validation, Search, compiler, adapter and response metadata."""
    start = datetime(2026, 9, 8, tzinfo=UTC) + timedelta(microseconds=1)
    end = start + timedelta(seconds=100)
    groups = [
        {"id": "time", "kind": "time", "field_name": "_time", "interval": requested},
        {"id": "service", "kind": "field", "field_name": "service"},
    ]
    if not time_first:
        groups.reverse()

    async def run() -> None:
        calls = []

        def respond(request: httpx.Request) -> httpx.Response:
            form = parse_qs(request.content.decode())
            calls.append(form)
            assert form["start"] == [start.isoformat().replace("+00:00", "Z")]
            assert form["end"] == [end.isoformat().replace("+00:00", "Z")]
            assert "_time:2s" in form["query"][0]
            assert "#" not in form["query"][0]
            assert form["limit"] == ["2001"]
            assert form["query"][0].endswith('sort by ("_time") limit 2001')
            # Synthetic events at the first and last partial bucket, in two series.
            rows = [
                {"_time": "2026-09-08T00:00:00Z", "service": service, "metric_0": "2"}
                for service in ("a", "b")
            ] + [
                {"_time": "2026-09-08T00:01:40Z", "service": service, "metric_0": "3"}
                for service in ("a", "b")
            ]
            return httpx.Response(
                200, content="\n".join(json.dumps(row) for row in rows)
            )

        async with httpx.AsyncClient(
            base_url="http://synthetic", transport=httpx.MockTransport(respond)
        ) as upstream:
            search = Search(VictoriaLogsClient(upstream), max_aggregation_buckets=100)
            async with httpx.AsyncClient(
                base_url="http://test",
                transport=httpx.ASGITransport(app=create_app(search)),
            ) as client:
                limits = (await client.get("/api/v1/sources")).json()["query_limits"]
                assert limits["max_aggregation_buckets"] == 100
                response = await client.post(
                    "/api/v1/search/aggregate",
                    json={
                        "query": query,
                        "time_range": {
                            "type": "absolute",
                            "start": start.isoformat(),
                            "end": end.isoformat(),
                        },
                        "widgets": [
                            {
                                "widget_id": "budget",
                                "data": {
                                    "groupings": groups,
                                    "metrics": [{"id": "count", "aggregator": "count"}],
                                    "row_limit": 1,
                                },
                            }
                        ],
                    },
                )
        assert response.status_code == 200
        payload = response.json()
        assert payload["resolved_time_range"] == {
            "start": start.isoformat().replace("+00:00", "Z"),
            "end": end.isoformat().replace("+00:00", "Z"),
        }
        result = payload["results"][0]
        assert not result["truncated"] and len(result["rows"]) == 4
        assert sum(row["values"]["count"] for row in result["rows"]) == 10
        assert result["time_intervals"] == [
            {
                "grouping_id": "time",
                "requested_interval": requested,
                "resolved_interval": "2s",
                "resolution_reason": "bucket_budget",
                "bucket_count": 51,
            }
        ]
        assert len(calls) == 1

    asyncio.run(run())


def test_impossible_one_bucket_returns_item_error_without_upstream() -> None:
    """Never alter the search boundaries to make an impossible UTC budget fit."""

    async def run() -> None:
        def respond(request: httpx.Request) -> httpx.Response:
            raise AssertionError("impossible budget must fail before upstream I/O")

        async with httpx.AsyncClient(
            base_url="http://synthetic", transport=httpx.MockTransport(respond)
        ) as upstream:
            search = Search(VictoriaLogsClient(upstream), max_aggregation_buckets=1)
            async with httpx.AsyncClient(
                base_url="http://test",
                transport=httpx.ASGITransport(app=create_app(search)),
            ) as client:
                response = await client.post(
                    "/api/v1/search/aggregate",
                    json={
                        "query": "*",
                        "time_range": {
                            "type": "absolute",
                            "start": "1969-12-31T23:59:59Z",
                            "end": "1970-01-01T00:00:01Z",
                        },
                        "widgets": [
                            {
                                "widget_id": "budget",
                                "data": {
                                    "groupings": [
                                        {
                                            "id": "time",
                                            "kind": "time",
                                            "field_name": "_time",
                                            "interval": "1s",
                                        }
                                    ],
                                    "metrics": [{"id": "count", "aggregator": "count"}],
                                },
                            }
                        ],
                    },
                )
        assert response.status_code == 200
        result = response.json()["results"][0]
        assert result["status"] == "error"
        assert result["code"] == "AGGREGATION_BUCKET_BUDGET_EXCEEDED"
        assert not result["retryable"] and "rows" not in result

    asyncio.run(run())


@pytest.mark.parametrize(
    ("start", "end"),
    [
        ("0001-01-01T00:00:00+14:00", "0001-01-01T00:01:00+14:00"),
        ("9999-12-31T23:58:00-14:00", "9999-12-31T23:59:00-14:00"),
    ],
)
def test_utc_overflow_returns_item_error_before_upstream(start, end) -> None:
    """Reject aware local dates that cannot be represented in UTC without crashing."""

    async def run() -> None:
        def respond(request: httpx.Request) -> httpx.Response:
            raise AssertionError("invalid UTC boundary must fail before upstream")

        async with (
            httpx.AsyncClient(
                base_url="http://synthetic", transport=httpx.MockTransport(respond)
            ) as upstream,
            httpx.AsyncClient(
                base_url="http://test",
                transport=httpx.ASGITransport(
                    app=create_app(Search(VictoriaLogsClient(upstream)))
                ),
            ) as client,
        ):
            response = await client.post(
                "/api/v1/search/aggregate",
                json={
                    "query": "*",
                    "time_range": {"type": "absolute", "start": start, "end": end},
                    "widgets": [
                        {
                            "widget_id": "budget",
                            "data": {
                                "groupings": [
                                    {
                                        "id": "time",
                                        "kind": "time",
                                        "field_name": "_time",
                                        "interval": "auto",
                                    }
                                ],
                                "metrics": [{"id": "count", "aggregator": "count"}],
                            },
                        }
                    ],
                },
            )
        assert response.status_code == 200
        result = response.json()["results"][0]
        assert result["status"] == "error" and result["code"] == "INVALID_AGGREGATION"
        assert "rows" not in result

    asyncio.run(run())


@pytest.mark.parametrize(
    ("query", "interval", "code"),
    [
        (
            "options(ignore_global_time_filter=true) *",
            "1s",
            "UNSUPPORTED_AGGREGATION_QUERY",
        ),
        (
            '# leading comment\nOPTIONS ( ignore_global_time_filter = "1" ) *',
            "1s",
            "UNSUPPORTED_AGGREGATION_QUERY",
        ),
        ("options(time_offset=1d) *", "1s", "UNSUPPORTED_AGGREGATION_QUERY"),
        (
            "service:in(options(ignore_global_time_filter=true) *)",
            "1s",
            "UNSUPPORTED_AGGREGATION_QUERY",
        ),
        ("*", "9223372037s", "INVALID_AGGREGATION"),
        ("*", "131072d", "INVALID_AGGREGATION"),
        ("*", "4611686019s", "INVALID_AGGREGATION"),
        ("*", "9223372035s", "INVALID_AGGREGATION"),
    ],
)
def test_http_unsafe_bucket_queries_fail_before_upstream(query, interval, code) -> None:
    """Reject directives and duration overflow that can bypass the bucket budget."""

    async def run() -> None:
        def respond(request: httpx.Request) -> httpx.Response:
            raise AssertionError("unsafe bucket queries must fail before upstream I/O")

        async with (
            httpx.AsyncClient(
                base_url="http://synthetic", transport=httpx.MockTransport(respond)
            ) as upstream,
            httpx.AsyncClient(
                base_url="http://test",
                transport=httpx.ASGITransport(
                    app=create_app(Search(VictoriaLogsClient(upstream)))
                ),
            ) as client,
        ):
            response = await client.post(
                "/api/v1/search/aggregate",
                json={
                    "query": query,
                    "time_range": {"type": "relative", "duration": "1h"},
                    "widgets": [
                        {
                            "widget_id": "budget",
                            "data": {
                                "groupings": [
                                    {
                                        "id": "time",
                                        "kind": "time",
                                        "field_name": "_time",
                                        "interval": interval,
                                    }
                                ],
                                "metrics": [{"id": "count", "aggregator": "count"}],
                            },
                        }
                    ],
                },
            )
        assert response.status_code == 200
        result = response.json()["results"][0]
        assert result["status"] == "error"
        assert result["code"] == code
        assert not result["retryable"] and "rows" not in result

    asyncio.run(run())


def test_raw_backslash_cannot_hide_a_pipeline_from_the_compiler() -> None:
    """Reject pipes after a raw string ending with a backslash."""
    request = AggregationRequest(
        "widget",
        "",
        AggregationSpec((), (MetricSpec("count", "count", None, None),), (), None),
    )
    with pytest.raises(SearchError) as caught:
        compile_aggregation("message:=`a\\` | stats count()", request)
    assert caught.value.code == "UNSUPPORTED_PIPELINE_QUERY"


def test_one_bucket_for_a_distant_day_uses_a_representable_interval() -> None:
    """Keep day-step doubling below the nanosecond duration representation limit."""
    resolved = _range("2149-06-06T23:59:59.999999Z", "2149-06-07T00:00:00.000001Z")
    result = resolve_grouping_interval(
        GroupingSpec("time", "time", "_time", "1s"), resolved, 1
    )
    assert result.resolved_interval == "106751d"
    assert result.bucket_count == 1


def test_largest_supported_seconds_interval_preserves_the_requested_step() -> None:
    """Accept the last safe second value rather than an overflow-saturated duration."""
    result = resolve_grouping_interval(
        GroupingSpec("time", "time", "_time", "9223372036s"),
        _range("2026-09-08T00:00:00Z", "2026-09-08T01:00:00Z"),
        1,
    )
    assert result.resolved_interval == "9223372036s"
    assert result.bucket_count == 1
