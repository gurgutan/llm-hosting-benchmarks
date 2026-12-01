"""Contract tests for the bounded aggregation compiler."""

from datetime import UTC, datetime, timedelta

import pytest

from modules.search.aggregation.compiler import compile_aggregation
from modules.search.aggregation.contracts import (
    AggregationRequest,
    AggregationSpec,
    GroupingSpec,
    MetricSpec,
    SortSpec,
)
from modules.search.contracts import ResolvedTimeRange
from modules.search.errors import SearchError


def test_compile_aggregation_keeps_optional_filter_optional() -> None:
    """Allow an empty widget filter for ordinary aggregate requests."""
    compiled = compile_aggregation(
        "service: api",
        AggregationRequest(
            widget_id="widget-1",
            filter_clause="",
            data=AggregationSpec(
                groupings=(),
                metrics=(MetricSpec("metric", "count", None, None),),
                sort=(),
                row_limit=None,
            ),
        ),
    )

    assert compiled.query == "service: api | stats count() as metric_0 | limit 2"
    assert compiled.row_limit == 1
    assert compiled.fetch_limit == 2


def test_compile_aggregation_sorts_by_grouping_and_metric_ids() -> None:
    """Resolve public sort ids against compiled field names and metric aliases."""
    compiled = compile_aggregation(
        "service: api",
        AggregationRequest(
            widget_id="widget-1",
            filter_clause='status: "500"',
            data=AggregationSpec(
                groupings=(GroupingSpec("group-url", "field", "request.path", None),),
                metrics=(MetricSpec("metric-p95", "percentile", "elapsed_ms", 0.95),),
                sort=(
                    SortSpec("group-url", "ascending"),
                    SortSpec("metric-p95", "descending"),
                ),
                row_limit=10,
            ),
        ),
    )

    assert compiled.query == (
        '(service: api) AND (status: "500")'
        ' | stats by ("request.path") quantile(0.95, "elapsed_ms") if ("elapsed_ms":*) as metric_0'
        ' | sort by ("request.path" asc, metric_0 desc) limit 2001'
    )
    assert compiled.grouping_sources == (("group-url", "request.path"),)
    assert compiled.metric_aliases == (("metric-p95", "metric_0"),)


def test_compile_aggregation_rejects_pipeline_in_query_and_filter() -> None:
    """Refuse aggregate composition for pipeline-stage queries."""
    request = AggregationRequest(
        widget_id="widget-1",
        filter_clause="status: 500",
        data=AggregationSpec(
            groupings=(),
            metrics=(MetricSpec("metric", "count", None, None),),
            sort=(),
            row_limit=None,
        ),
    )

    try:
        compile_aggregation("service: api | extract foo", request)
    except SearchError as error:
        assert error.code == "UNSUPPORTED_PIPELINE_QUERY"
    else:
        raise AssertionError("pipeline query must be rejected")

    try:
        compile_aggregation(
            "service: api",
            request.__class__(
                widget_id=request.widget_id,
                filter_clause="status: 500 | stats count()",
                data=request.data,
            ),
        )
    except SearchError as error:
        assert error.code == "UNSUPPORTED_PIPELINE_QUERY"
    else:
        raise AssertionError("pipeline filter must be rejected")


@pytest.mark.parametrize("time_first", [True, False])
def test_compile_time_and_field_groupings(time_first: bool) -> None:
    """Preserve mixed grouping identities and temporal bounds in either order."""
    groupings = (
        GroupingSpec("group-time", "time", "_time", "10s"),
        GroupingSpec("group-field", "field", "elapsed_time", None),
    )
    if not time_first:
        groupings = tuple(reversed(groupings))
    compiled = compile_aggregation(
        "*",
        AggregationRequest(
            "mixed",
            "",
            AggregationSpec(
                groupings,
                (MetricSpec("count", "count", None, None),),
                (),
                None,
            ),
        ),
        ResolvedTimeRange(
            datetime(2026, 9, 8, tzinfo=UTC),
            datetime(2026, 9, 8, tzinfo=UTC) + timedelta(minutes=10),
        ),
    )
    expression = (
        '_time:10s, "elapsed_time"' if time_first else '"elapsed_time", _time:10s'
    )
    assert compiled.query == (
        f'* | stats by ({expression}) count() as metric_0 | sort by ("_time") limit 2001'
    )
    assert compiled.row_limit is None
    assert compiled.fetch_limit == 2001
    assert compiled.grouping_sources == tuple(
        (group.id, group.field_name) for group in groupings
    )
    assert compiled.metric_aliases == (("count", "metric_0"),)


def test_compile_aggregation_rejects_two_time_groupings() -> None:
    """Reject ambiguous duplicate time axes before querying upstream."""
    request = AggregationRequest(
        "two-times",
        "",
        AggregationSpec(
            (
                GroupingSpec("first", "time", "_time", "10s"),
                GroupingSpec("second", "time", "_time", "1m"),
            ),
            (MetricSpec("count", "count", None, None),),
            (),
            None,
        ),
    )
    with pytest.raises(SearchError) as caught:
        compile_aggregation("*", request)
    assert caught.value.code == "INVALID_AGGREGATION"


def test_compile_fractional_percentile() -> None:
    """Preserve P99.9 precision in the upstream quantile argument."""
    request = AggregationRequest(
        "percentile",
        "",
        AggregationSpec(
            (), (MetricSpec("p999", "percentile", "elapsed_ms", 0.999),), (), None
        ),
    )
    compiled = compile_aggregation("*", request)
    assert (
        compiled.query
        == '* | stats quantile(0.999, "elapsed_ms") if ("elapsed_ms":*) as metric_0 | limit 2'
    )


def test_percentile_filter_does_not_remove_events_from_count_or_categories() -> None:
    """Apply empty-value eligibility independently to each metric within its group."""
    compiled = compile_aggregation(
        "*",
        AggregationRequest(
            "mixed",
            "",
            AggregationSpec(
                (),
                (
                    MetricSpec("count", "count", None, None),
                    MetricSpec("categories", "cardinality", "service", None),
                    MetricSpec("numeric", "percentile", "duration", 0.999),
                ),
                (),
                None,
            ),
        ),
    )
    assert compiled.query == (
        '* | stats count() as metric_0, count_uniq("service") as metric_1, '
        'quantile(0.999, "duration") if ("duration":*) as metric_2 | limit 2'
    )


def test_percentile_precision_does_not_round_up_to_one() -> None:
    """Preserve valid percentiles close to the upper boundary."""
    request = AggregationRequest(
        widget_id="precision",
        filter_clause="",
        data=AggregationSpec(
            groupings=(),
            metrics=(MetricSpec("tail", "percentile", "duration", 0.9999999),),
            sort=(),
            row_limit=None,
        ),
    )

    assert 'quantile(0.9999999, "duration")' in compile_aggregation("*", request).query
