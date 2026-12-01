"""Verify group budgets, explicit filter domains and metric-specific limits."""

import asyncio
import json
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs

import httpx
import pytest

from modules.search.aggregation.budgets import AggregationBudgets, bind_budgets
from modules.search.aggregation.compiler import compile_aggregation
from modules.search.aggregation.contracts import (
    AggregationRequest,
    AggregationSpec,
    GroupingSpec,
    MetricSpec,
)
from modules.search.aggregation.scope import finite_scope
from modules.search.contracts import ResolvedTimeRange
from modules.search.errors import SearchError
from modules.search.service import Search
from modules.search.victorialogs.client import VictoriaLogsClient

START = datetime(2026, 10, 1, tzinfo=UTC)
COUNT = (MetricSpec("count", "count", None, None),)
DEFAULT_BUDGETS = AggregationBudgets()
FIELD = GroupingSpec("level", "field", "level", None)
TIME = GroupingSpec("time", "time", "_time", "1m")


def _request(
    scope: str,
    groups: tuple[GroupingSpec, ...] = (TIME, FIELD),
    metrics: tuple[MetricSpec, ...] = COUNT,
    limit: int | None = None,
) -> AggregationRequest:
    return AggregationRequest(
        "test", scope, AggregationSpec(groups, metrics, (), limit)
    )


def _bind(
    request: AggregationRequest,
    budgets: AggregationBudgets = DEFAULT_BUDGETS,
    seconds: int = 600,
    query: str = "*",
    start: datetime = START,
):
    return bind_budgets(
        compile_aggregation(
            query,
            request,
            ResolvedTimeRange(start, start + timedelta(seconds=seconds)),
            max_groups=budgets.max_groups,
        ),
        query,
        request,
        start,
        start + timedelta(seconds=seconds),
        budgets,
    )


@pytest.mark.parametrize(
    "scope",
    [
        "level:in(*)",
        'level:in("a") OR *',
        'NOT level:in("a")',
        'level:="a"*',
        "level:in(* | uniq by (level))",
        'level:"a"',
        'level:~"a"',
        'level:in("a") AND',
    ],
)
def test_unknown_syntax_never_proves_a_finite_domain(scope: str) -> None:
    """Do not infer cardinality from unsupported or widening filters."""
    assert finite_scope(scope) == {}
    if "|" in scope:
        with pytest.raises(SearchError, match="pipeline"):
            _bind(_request(scope))
    else:
        assert _bind(_request(scope)).field_domains == ()


def test_exact_literals_intersect_and_preserve_missing_and_json_values() -> None:
    """Treat empty/missing as one domain value and arrays as scalar strings."""
    request = _request('level:in("", "INFO", "[1,2]", "INFO")')
    compiled = _bind(request, query='level:in("", "[1,2]")')
    assert compiled.field_domains == (("level", frozenset({"", "[1,2]"})),)
    assert 'level:in("", "INFO", "[1,2]", "INFO")' in compiled.query
    assert "uniq" not in compiled.query


@pytest.mark.parametrize(
    "scope",
    ['level:="1.0"', 'level:in("127.0.0.1")', 'level:="2026-10-01T00:00:00Z"'],
)
def test_typed_literals_do_not_require_a_finite_domain(scope: str) -> None:
    """Typed values can be grouped even when their domain cannot be proven."""
    assert not finite_scope(scope)
    assert _bind(_request(scope)).max_groups == 2000


@pytest.mark.parametrize("field", ["level*", "*"])
def test_wildcard_grouping_fields_are_rejected(field: str) -> None:
    """Grouping identifies a concrete field, not a field-name pattern."""
    with pytest.raises(SearchError) as caught:
        _bind(_request("", (GroupingSpec("field", "field", field, None),)))
    assert caught.value.code == "INVALID_AGGREGATION"


def test_ambiguous_extra_conjunct_cannot_reduce_a_proven_symbolic_domain() -> None:
    """Keep the safe lexical bound instead of intersecting coercible literals."""
    assert finite_scope('level:="INFO" level:="1.0"') == {
        "level": frozenset({"INFO"}),
    }


def test_special_float_spellings_are_lexical_values_in_vl_encoder() -> None:
    """Retain documented string-only NaN/Inf variants without typed coercion."""
    assert finite_scope('level:in("NaN","nan","Inf","infinity")') == {
        "level": frozenset({"NaN", "nan", "Inf", "infinity"}),
    }


def test_cardinality_requires_finite_metric_domain_and_ignores_empty() -> None:
    """Keep exact count_uniq state finite without approximate or capped success."""
    metrics = (MetricSpec("distinct", "cardinality", "service", None),)
    with pytest.raises(SearchError) as caught:
        _bind(_request("", (), metrics))
    assert caught.value.code == "AGGREGATION_CARDINALITY_SCOPE_REQUIRED"
    compiled = _bind(_request('service:in("","api","worker")', (), metrics))
    assert compiled.cardinality_bounds == (("metric_0", 2),)
    with pytest.raises(SearchError) as caught:
        _bind(
            _request('service:in("a","b","c")', (), metrics),
            AggregationBudgets(max_groups=2),
        )
    assert caught.value.code == "AGGREGATION_CARDINALITY_EXCEEDED"


def test_cardinality_of_grouping_key_has_one_value_per_group() -> None:
    """The key itself has at most one nonempty value within each group."""
    metric = (MetricSpec("distinct", "cardinality", "level", None),)
    compiled = _bind(_request("", (FIELD,), metric))
    assert compiled.cardinality_bounds == (("metric_0", 1),)


def test_metric_alias_avoids_a_grouping_key_with_the_same_name() -> None:
    """Keep the grouping value, distinct count and bound on different columns."""
    grouped = GroupingSpec("key", "field", "metric_0", None)
    metric = MetricSpec("distinct", "cardinality", "metric_0", None)
    compiled = _bind(_request("", (grouped,), (metric,)))
    assert compiled.grouping_sources == (("key", "metric_0"),)
    assert compiled.metric_aliases == (("distinct", "metric_1"),)
    assert compiled.cardinality_bounds == (("metric_1", 1),)
    assert 'count_uniq("metric_0") as metric_1' in compiled.query


def test_group_budget_is_not_estimated_from_domain_product() -> None:
    """Possible combinations do not imply that those groups actually exist."""
    other = GroupingSpec("host", "field", "host", None)
    scope = "level:in(" + ",".join(json.dumps(f"v{i}") for i in range(45)) + ")"
    scope += " host:in(" + ",".join(json.dumps(f"v{i}") for i in range(45)) + ")"
    assert _bind(_request(scope, (FIELD, other), limit=1)).max_groups == 2000


def test_explicit_row_limit_cannot_exceed_technical_budget() -> None:
    """Reject oversized field-table output independently of domain cardinality."""
    with pytest.raises(SearchError) as caught:
        _bind(_request('level:="INFO"', (FIELD,), limit=2001))
    assert caught.value.code == "AGGREGATION_ROW_LIMIT_EXCEEDED"


@pytest.mark.parametrize("aggregator", ["percentile", "cardinality"])
def test_heavy_range_boundary_is_inclusive_and_rejected_before_io(aggregator) -> None:
    """Only heavy metrics receive the narrower range policy."""
    metric = MetricSpec(
        "heavy", aggregator, "duration", 0.95 if aggregator == "percentile" else None
    )
    request = _request('duration:="known"', (), (metric,))
    assert _bind(request, seconds=3600).heavy
    with pytest.raises(SearchError) as caught:
        _bind(request, seconds=3601)
    assert caught.value.code == "AGGREGATION_HEAVY_RANGE_EXCEEDED"
    assert not _bind(_request("", ()), seconds=3601).heavy


@pytest.mark.parametrize(
    "query",
    ["*) OR (_msg:*", "options(ignore_global_time_filter=true) *"],
)
def test_filter_composition_cannot_escape_domain_or_time_budget(query: str) -> None:
    """Reject unbalanced filters and overriding query options."""
    with pytest.raises(SearchError) as caught:
        _bind(_request('level:in("INFO")'), query=query)
    assert caught.value.code in {
        "INVALID_AGGREGATION_QUERY",
        "UNSUPPORTED_PIPELINE_QUERY",
        "UNSUPPORTED_AGGREGATION_QUERY",
    }


def test_cardinality_scope_rejection_does_not_execute_upstream() -> None:
    """Reject unbounded distinct state before allocating upstream work."""

    async def run() -> None:
        calls = 0

        def handler(_: httpx.Request) -> httpx.Response:
            nonlocal calls
            calls += 1
            pytest.fail("unbounded cardinality must be rejected before HTTP")

        from modules.search.contracts import AggregateBatchRequest, RelativeTimeRange

        async with httpx.AsyncClient(
            base_url="https://logs.test", transport=httpx.MockTransport(handler)
        ) as upstream:
            search = Search(VictoriaLogsClient(upstream))
            result = await search.aggregate(
                AggregateBatchRequest(
                    "*",
                    RelativeTimeRange(timedelta(minutes=15)),
                    (
                        _request(
                            "", (), (MetricSpec("d", "cardinality", "service", None),)
                        ),
                    ),
                )
            )
            assert result.results[0].status == "error"
            assert result.results[0].code == "AGGREGATION_CARDINALITY_SCOPE_REQUIRED"
            assert not calls

    asyncio.run(run())


@pytest.mark.parametrize(
    "value",
    [3, 10**400, "NaN", -1, "1.5", "2.0000000000000001", "1e-1000", True, None],
)
def test_cardinality_response_violation_remains_an_item_error(value) -> None:
    """Drop invalid distinct counts without failing unrelated scalar siblings."""

    async def run() -> None:
        def handler(request: httpx.Request) -> httpx.Response:
            query = parse_qs(request.content.decode())["query"][0]
            metric = value if "count_uniq" in query else "1"
            return httpx.Response(200, content=json.dumps({"metric_0": metric}))

        from modules.search.contracts import AggregateBatchRequest, RelativeTimeRange

        async with httpx.AsyncClient(
            base_url="https://logs.test", transport=httpx.MockTransport(handler)
        ) as upstream:
            search = Search(VictoriaLogsClient(upstream))
            result = await search.aggregate(
                AggregateBatchRequest(
                    "*",
                    RelativeTimeRange(timedelta(minutes=15)),
                    (
                        _request(
                            'service:in("api","worker")',
                            (),
                            (MetricSpec("distinct", "cardinality", "service", None),),
                        ),
                        AggregationRequest(
                            "sibling", "", AggregationSpec((), COUNT, (), None)
                        ),
                    ),
                )
            )
            assert result.results[0].status == "error"
            assert result.results[0].code == "AGGREGATION_CARDINALITY_EXCEEDED"
            assert result.results[1].status == "ready"

    asyncio.run(run())


@pytest.mark.parametrize("filter_clause", ["", 'level:in("", "INFO", "WARN", "[1,2]")'])
def test_next_execution_includes_new_matching_categories(filter_clause: str) -> None:
    """Repeated searches see new groups with and without an explicit domain."""
    from modules.search.contracts import AbsoluteTimeRange, AggregateBatchRequest

    async def run() -> None:
        queries: list[str] = []
        categories = ["INFO"]

        def handler(request: httpx.Request) -> httpx.Response:
            query = parse_qs(request.content.decode())["query"][0]
            queries.append(query)
            rows = [{"level": value, "metric_0": "1"} for value in categories]
            return httpx.Response(
                200, content="\n".join(json.dumps(row) for row in rows)
            )

        request = AggregateBatchRequest(
            "service:api",
            AbsoluteTimeRange(START, START + timedelta(minutes=15)),
            (_request(filter_clause, (FIELD,)),),
        )
        async with httpx.AsyncClient(
            base_url="https://logs.test", transport=httpx.MockTransport(handler)
        ) as upstream:
            search = Search(VictoriaLogsClient(upstream))
            for additions in ([], ["WARN", "", "[1,2]"]):
                categories.extend(additions)
                ready = (await search.aggregate(request)).results[0]
                assert ready.status == "ready"
                assert {row.values["level"] for row in ready.rows} == set(categories)
            assert len(queries) == 2
            assert queries[0] == queries[1]
            assert "stats by" in queries[0] and "uniq" not in queries[0]
            if filter_clause:
                assert filter_clause in queries[0]

    asyncio.run(run())


@pytest.mark.parametrize(
    "rows, code",
    [
        ([{"level": "NEW", "metric_0": "1"}], "AGGREGATION_SCOPE_VIOLATION"),
        ([{"level": "INFO", "metric_0": "1"}] * 3, "AGGREGATION_GROUPS_EXCEEDED"),
    ],
)
def test_upstream_violations_never_publish_partial_rows(rows, code: str) -> None:
    """Discard all rows if a source violates its finite result contract."""

    async def run() -> None:
        def handler(_: httpx.Request) -> httpx.Response:
            return httpx.Response(
                200, content="\n".join(json.dumps(row) for row in rows)
            )

        from modules.search.contracts import AggregateBatchRequest, RelativeTimeRange

        async with httpx.AsyncClient(
            base_url="https://logs.test", transport=httpx.MockTransport(handler)
        ) as upstream:
            search = Search(
                VictoriaLogsClient(upstream),
                aggregation_budgets=AggregationBudgets(max_groups=2),
            )
            result = await search.aggregate(
                AggregateBatchRequest(
                    "*",
                    RelativeTimeRange(timedelta(seconds=60)),
                    (_request('level:="INFO"'),),
                )
            )
            assert result.results[0].status == "error"
            assert result.results[0].code == code

    asyncio.run(run())
