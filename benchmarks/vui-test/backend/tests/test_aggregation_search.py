"""Behavior tests for aggregate search orchestration."""

import asyncio
from datetime import UTC, datetime, timedelta

from modules.search.aggregation.contracts import (
    AggregationRequest,
    AggregationSpec,
    GroupingSpec,
    MetricSpec,
    SortSpec,
)
from modules.search.contracts import (
    AggregateBatchRequest,
    AggregateQuerySpec,
    FieldSpec,
    HitsSeries,
    HitsSpec,
    LogEvent,
    QuerySpec,
    RelativeTimeRange,
)
from modules.search.service import Search


class AggregateOnlyVictoriaLogs:
    """Provide deterministic aggregate responses for Search tests."""

    def __init__(self) -> None:
        self.aggregate_specs: list[AggregateQuerySpec] = []

    async def query_logs(self, spec: QuerySpec) -> list[LogEvent]:
        return [LogEvent(fields={"_msg": spec.query})]

    async def query_hits(self, spec: HitsSpec) -> HitsSeries:
        return HitsSeries((spec.start,), (1,), 1)

    async def query_fields(self, spec: FieldSpec) -> tuple[str, ...]:
        return ("_msg",)

    async def query_aggregate(
        self,
        spec: AggregateQuerySpec,
    ) -> list[dict[str, str | int | float | bool | None]]:
        self.aggregate_specs.append(spec)
        return [
            {"service": "api", "metric_0": "12", "metric_1": "NaN"},
            {"service": "worker", "metric_0": "3.5", "metric_1": True},
        ]


def test_aggregate_deduplicates_equivalent_specs_and_normalizes_metrics() -> None:
    """Execute one upstream query for identical widgets and fan out the result."""

    async def run() -> None:
        adapter = AggregateOnlyVictoriaLogs()
        search = Search(
            client=adapter,
            aggregate_client=adapter,
            clock=lambda: datetime(2026, 9, 4, 9, 0, tzinfo=UTC),
            request_id_factory=lambda: "aggregate-1",
        )
        shared_data = AggregationSpec(
            groupings=(GroupingSpec("group-service", "field", "service", None),),
            metrics=(
                MetricSpec("metric-count", "count", None, None),
                MetricSpec("metric-p95", "percentile", "elapsed_ms", 0.95),
            ),
            sort=(),
            row_limit=10,
        )
        snapshot = await search.aggregate(
            AggregateBatchRequest(
                query='service:in("api","worker")',
                time_range=RelativeTimeRange(duration=timedelta(minutes=15)),
                widgets=(
                    AggregationRequest("widget-a", "", shared_data),
                    AggregationRequest("widget-b", "", shared_data),
                ),
            )
        )

        assert snapshot.request_id == "aggregate-1"
        assert len(adapter.aggregate_specs) == 1
        first = snapshot.results[0]
        second = snapshot.results[1]
        assert first.status == "ready"
        assert second.status == "ready"
        assert first.widget_id == "widget-a"
        assert second.widget_id == "widget-b"
        assert first.rows[0].values == {
            "group-service": "api",
            "metric-count": 12,
            "metric-p95": None,
        }
        assert first.rows[1].values == {
            "group-service": "worker",
            "metric-count": 3.5,
            "metric-p95": None,
        }
        assert second.rows[0].values == first.rows[0].values

    asyncio.run(run())



def test_aggregate_shares_sorted_query_across_row_limits() -> None:
    """Count the complete sorted result before slicing each widget separately."""

    async def run() -> None:
        adapter = AggregateOnlyVictoriaLogs()
        search = Search(client=adapter, aggregate_client=adapter)
        def data(limit: int) -> AggregationSpec:
            return AggregationSpec(
                groupings=(GroupingSpec("service", "field", "service", None),),
                metrics=(MetricSpec("count", "count", None, None),),
                sort=(SortSpec("count", "descending"),),
                row_limit=limit,
            )

        snapshot = await search.aggregate(
            AggregateBatchRequest(
                query="*",
                time_range=RelativeTimeRange(duration=timedelta(minutes=15)),
                widgets=(
                    AggregationRequest("one", "", data(1)),
                    AggregationRequest("two", "", data(2)),
                ),
            )
        )
        assert len(adapter.aggregate_specs) == 1
        assert "sort by (metric_0 desc) limit 2001" in adapter.aggregate_specs[0].query
        one, two = snapshot.results
        assert one.status == "ready"
        assert two.status == "ready"
        assert len(one.rows) == 1 and len(two.rows) == 2
        assert one.rows[0].values == {"service": "api", "count": 12}
        assert one.total_groups == two.total_groups == 2
        assert one.truncated and not two.truncated

    asyncio.run(run())

def test_aggregate_returns_item_error_and_timeout_without_failing_batch() -> None:
    """Keep batch semantics item-scoped for compile errors and timeouts."""

    class SlowAggregateVictoriaLogs(AggregateOnlyVictoriaLogs):
        async def query_aggregate(
            self,
            spec: AggregateQuerySpec,
        ) -> list[dict[str, str | int | float | bool | None]]:
            await asyncio.Event().wait()
            return []

    async def run() -> None:
        adapter = SlowAggregateVictoriaLogs()
        search = Search(
            client=adapter,
            aggregate_client=adapter,
            clock=lambda: datetime(2026, 9, 4, 9, 0, tzinfo=UTC),
            aggregate_overall_timeout_seconds=0.01,
        )
        snapshot = await search.aggregate(
            AggregateBatchRequest(
                query="service: api",
                time_range=RelativeTimeRange(duration=timedelta(minutes=15)),
                widgets=(
                    AggregationRequest(
                        "widget-timeout",
                        "",
                        AggregationSpec(
                            groupings=(),
                            metrics=(MetricSpec("metric-count", "count", None, None),),
                            sort=(),
                            row_limit=None,
                        ),
                    ),
                    AggregationRequest(
                        "widget-error",
                        "status: 500 | stats count()",
                        AggregationSpec(
                            groupings=(),
                            metrics=(MetricSpec("metric-count", "count", None, None),),
                            sort=(),
                            row_limit=None,
                        ),
                    ),
                ),
            )
        )

        assert snapshot.results[0].status == "error"
        assert snapshot.results[0].code == "AGGREGATION_TIMEOUT"
        assert snapshot.results[1].status == "error"
        assert snapshot.results[1].code == "UNSUPPORTED_PIPELINE_QUERY"

    asyncio.run(run())


def test_aggregate_returns_compile_errors_without_starting_upstream_tasks() -> None:
    """Return item errors even when every widget is rejected before I/O."""

    class TrackingVictoriaLogs(AggregateOnlyVictoriaLogs):
        async def query_aggregate(
            self,
            spec: AggregateQuerySpec,
        ) -> list[dict[str, str | int | float | bool | None]]:
            raise AssertionError("upstream aggregate must not start")

    async def run() -> None:
        adapter = TrackingVictoriaLogs()
        search = Search(
            client=adapter,
            aggregate_client=adapter,
            clock=lambda: datetime(2026, 9, 4, 9, 0, tzinfo=UTC),
        )
        snapshot = await search.aggregate(
            AggregateBatchRequest(
                query='service: "a|b"',
                time_range=RelativeTimeRange(duration=timedelta(minutes=15)),
                widgets=(
                    AggregationRequest(
                        "widget-a",
                        "status: 500 | stats count()",
                        AggregationSpec(
                            groupings=(),
                            metrics=(MetricSpec("metric-count", "count", None, None),),
                            sort=(),
                            row_limit=None,
                        ),
                    ),
                ),
            )
        )

        assert snapshot.results[0].status == "error"
        assert snapshot.results[0].code == "UNSUPPORTED_PIPELINE_QUERY"

    asyncio.run(run())


def test_aggregate_limits_batch_concurrency_to_two_operations() -> None:
    """Keep aggregate fan-out within the batch-local concurrency cap."""

    class ConcurrencyVictoriaLogs(AggregateOnlyVictoriaLogs):
        def __init__(self) -> None:
            super().__init__()
            self.active = 0
            self.peak = 0
            self.reached_two = asyncio.Event()
            self.release = asyncio.Event()

        async def query_aggregate(
            self,
            spec: AggregateQuerySpec,
        ) -> list[dict[str, str | int | float | bool | None]]:
            self.aggregate_specs.append(spec)
            self.active += 1
            self.peak = max(self.peak, self.active)
            if self.active == 2:
                self.reached_two.set()
            await self.release.wait()
            self.active -= 1
            return [{"metric_0": "1"}]

    async def run() -> None:
        adapter = ConcurrencyVictoriaLogs()
        search = Search(
            client=adapter,
            aggregate_client=adapter,
            clock=lambda: datetime(2026, 9, 4, 9, 0, tzinfo=UTC),
        )
        task = asyncio.create_task(
            search.aggregate(
                AggregateBatchRequest(
                    query="service: api",
                    time_range=RelativeTimeRange(duration=timedelta(minutes=15)),
                    widgets=(
                        AggregationRequest(
                            "widget-a",
                            'service: "a"',
                            AggregationSpec(
                                groupings=(),
                                metrics=(
                                    MetricSpec("metric-count", "count", None, None),
                                ),
                                sort=(),
                                row_limit=None,
                            ),
                        ),
                        AggregationRequest(
                            "widget-b",
                            'service: "b"',
                            AggregationSpec(
                                groupings=(),
                                metrics=(
                                    MetricSpec("metric-count", "count", None, None),
                                ),
                                sort=(),
                                row_limit=None,
                            ),
                        ),
                        AggregationRequest(
                            "widget-c",
                            'service: "c"',
                            AggregationSpec(
                                groupings=(),
                                metrics=(
                                    MetricSpec("metric-count", "count", None, None),
                                ),
                                sort=(),
                                row_limit=None,
                            ),
                        ),
                    ),
                )
            )
        )
        await adapter.reached_two.wait()
        await asyncio.sleep(0)
        assert adapter.peak == 2
        adapter.release.set()
        await task

    asyncio.run(run())


def test_aggregate_can_disable_batch_concurrency_limit() -> None:
    """Start all aggregate operations when upstream limits are disabled."""

    class ConcurrencyVictoriaLogs(AggregateOnlyVictoriaLogs):
        def __init__(self) -> None:
            super().__init__()
            self.active = 0
            self.peak = 0
            self.all_started = asyncio.Event()
            self.release = asyncio.Event()

        async def query_aggregate(
            self,
            spec: AggregateQuerySpec,
        ) -> list[dict[str, str | int | float | bool | None]]:
            self.active += 1
            self.peak = max(self.peak, self.active)
            if self.active == 3:
                self.all_started.set()
            await self.release.wait()
            self.active -= 1
            return [{"metric_0": "1"}]

    async def run() -> None:
        adapter = ConcurrencyVictoriaLogs()
        search = Search(
            client=adapter,
            aggregate_client=adapter,
            clock=lambda: datetime(2026, 9, 4, 9, 0, tzinfo=UTC),
            max_concurrent_aggregates=None,
        )
        data = AggregationSpec(
            groupings=(),
            metrics=(MetricSpec("metric-count", "count", None, None),),
            sort=(),
            row_limit=None,
        )
        task = asyncio.create_task(
            search.aggregate(
                AggregateBatchRequest(
                    query="service: api",
                    time_range=RelativeTimeRange(duration=timedelta(minutes=15)),
                    widgets=tuple(
                        AggregationRequest(f"widget-{index}", f"service: {index}", data)
                        for index in range(3)
                    ),
                )
            )
        )
        await asyncio.wait_for(adapter.all_started.wait(), timeout=1)
        assert adapter.peak == 3
        adapter.release.set()
        await task

    asyncio.run(run())
