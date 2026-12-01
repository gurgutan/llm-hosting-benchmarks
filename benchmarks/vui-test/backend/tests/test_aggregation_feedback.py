"""Contracts for automatic buckets and optional percentile empty filtering."""

import asyncio
from datetime import UTC, datetime, timedelta

import pytest
from pydantic import ValidationError
from test_aggregation_search import AggregateOnlyVictoriaLogs

from modules.search.aggregation.compiler import compile_aggregation
from modules.search.aggregation.contracts import (
    AggregationRequest,
    AggregationSpec,
    GroupingSpec,
    MetricSpec,
)
from modules.search.aggregation.intervals import resolve_interval
from modules.search.aggregation.service import normalize_ready
from modules.search.contracts import (
    AggregateBatchRequest,
    AggregateQuerySpec,
    RelativeTimeRange,
    ResolvedTimeRange,
)
from modules.search.schemas import AggregateGroupingInput, AggregateMetricInput
from modules.search.service import Search


@pytest.mark.parametrize(
    ("seconds", "expected"),
    [
        (30, "1s"),
        (300, "5s"),
        (6000, "1m"),
        (7200, "2m"),
        (86400, "15m"),
        (8640000, "1d"),
    ],
)
def test_auto_rounds_up_to_readable_step(seconds: int, expected: str) -> None:
    """Cover short and long ranges and boundaries between convenient steps."""
    assert resolve_interval("auto", seconds) == expected
    assert resolve_interval("30s", seconds) == "30s"


def test_api_accepts_auto_and_independent_percentile_flags() -> None:
    """Preserve explicit flags and default older API metrics to empty exclusion."""
    assert (
        AggregateGroupingInput(
            id="time", kind="time", field_name="_time", interval="auto"
        )
        .to_domain()
        .interval
        == "auto"
    )
    metric = AggregateMetricInput(
        id="p95", aggregator="percentile", field_name="duration", percentile=0.95
    )
    assert metric.to_domain().exclude_empty
    assert (
        not metric.model_copy(update={"exclude_empty": False}).to_domain().exclude_empty
    )
    with pytest.raises(ValidationError):
        AggregateGroupingInput(
            id="time", kind="time", field_name="_time", interval="0m"
        )


def test_percentile_flags_are_local_and_escape_field_names() -> None:
    """Exclude empty values independently without numeric limits or global filtering."""
    request = AggregationRequest(
        "widget",
        "",
        AggregationSpec(
            (),
            (
                MetricSpec("p50", "percentile", 'a"b', 0.5),
                MetricSpec("p95", "percentile", "duration", 0.95, False),
                MetricSpec("count", "count", None, None),
            ),
            (),
            None,
        ),
    )
    query = compile_aggregation("*", request).query
    assert 'if ("a\\"b":*)' in query
    assert 'quantile(0.95, "duration") as metric_1, count() as metric_2' in query
    assert "range[" not in query
    assert query.count(" if ") == 1


def test_auto_service_uses_executed_range_and_retains_over_fifty_buckets() -> None:
    """Resolve each range anew and expose technical truncation without a fifty-row cap."""

    class BucketAdapter(AggregateOnlyVictoriaLogs):
        async def query_aggregate(
            self, spec: AggregateQuerySpec
        ) -> list[dict[str, str | int | float | bool | None]]:
            self.aggregate_specs.append(spec)
            return [{"_time": str(index), "metric_0": 1} for index in range(101)]

    async def run() -> None:
        adapter = BucketAdapter()
        search = Search(
            client=adapter,
            aggregate_client=adapter,
            clock=lambda: datetime(2026, 9, 7, tzinfo=UTC),
        )
        data = AggregationSpec(
            (GroupingSpec("time", "time", "_time", "auto"),),
            (MetricSpec("count", "count", None, None),),
            (),
            None,
        )
        for seconds, step in [(6000, "1m"), (86400, "15m")]:
            snapshot = await search.aggregate(
                AggregateBatchRequest(
                    "*",
                    RelativeTimeRange(timedelta(seconds=seconds)),
                    (AggregationRequest("widget", "", data),),
                )
            )
            result = snapshot.results[0]
            assert result.status == "ready"
            assert len(result.rows) == 101
            assert not result.truncated
            assert f"_time:{step}" in adapter.aggregate_specs[-1].query
            assert adapter.aggregate_specs[-1].query.endswith(" limit 2001")

    asyncio.run(run())


def test_manual_bucket_interval_retains_all_rows() -> None:
    """Coarsen a manual interval while retaining rows without a product row cap."""
    request = AggregationRequest(
        "time",
        "",
        AggregationSpec(
            (GroupingSpec("time", "time", "_time", "1s"),),
            (MetricSpec("count", "count", None, None),),
            (),
            None,
        ),
    )
    compiled = compile_aggregation(
        "*",
        request,
        ResolvedTimeRange(
            datetime(2026, 9, 7, tzinfo=UTC),
            datetime(2026, 9, 8, tzinfo=UTC),
        ),
    )
    result = normalize_ready(
        "time", compiled, [{"_time": str(index), "metric_0": 1} for index in range(121)]
    )
    assert "_time:2m" in compiled.query
    assert len(result.rows) == 121
    assert not result.truncated
