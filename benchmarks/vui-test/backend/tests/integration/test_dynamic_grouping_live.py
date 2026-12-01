"""Exercise dynamic grouping against an explicitly selected disposable source."""

import asyncio
import json
import os
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from urllib.parse import urlsplit
from uuid import uuid4

import httpx
import pytest

from modules.search.aggregation.contracts import (
    AggregationRequest,
    AggregationSpec,
    GroupingSpec,
    MetricSpec,
    SortSpec,
)
from modules.search.contracts import (
    AbsoluteTimeRange,
    AggregateBatchRequest,
    SearchRequest,
)
from modules.search.service import Search
from modules.search.victorialogs.client import VictoriaLogsClient


async def verify_metrics(
    search: Search,
    root: str,
    period: AbsoluteTimeRange,
    native: Callable[[str], Awaitable[list[dict[str, str]]]],
) -> None:
    """Compare all metrics and paired filters with the upstream query."""
    groups = (GroupingSpec("category", "field", "category", None),)
    metrics = (
        ("count", MetricSpec("metric", "count", None, None), "count()"),
        ("sum", MetricSpec("metric", "sum", "value", None), 'sum("value")'),
        ("avg", MetricSpec("metric", "avg", "value", None), 'avg("value")'),
        ("min", MetricSpec("metric", "min", "value", None), 'min("value")'),
        ("max", MetricSpec("metric", "max", "value", None), 'max("value")'),
        (
            "percentile",
            MetricSpec("metric", "percentile", "value", 0.95),
            'quantile(0.95, "value")',
        ),
        (
            "cardinality",
            MetricSpec("metric", "cardinality", "category", None),
            'count_uniq("category")',
        ),
    )
    for name, metric, expression in metrics:
        for selected in (
            groups,
            groups + (GroupingSpec("sub", "field", "sub", None),),
        ):
            widget = AggregationRequest(
                name,
                'kind:="small"',
                AggregationSpec(selected, (metric,), (), 50),
            )
            result = (
                await search.aggregate(AggregateBatchRequest(root, period, (widget,)))
            ).results[0]
            assert result.status == "ready", (name, result)
            fields = ", ".join(f'"{group.field_name}"' for group in selected)
            direct = await native(
                root
                + f' kind:="small" | stats by ({fields}) {expression}'
                + (f' if ("{metric.field_name}":*)' if metric.field_name else "")
                + " as metric"
            )

            def key(row, selected=selected):
                return tuple(str(row.get(group.field_name) or "") for group in selected)

            expected = {key(row): row["metric"] for row in direct}
            actual = {key(row.values): row.values["metric"] for row in result.rows}
            assert actual.keys() == expected.keys(), name
            for k, value in actual.items():
                assert float(str(value)) == pytest.approx(
                    float(expected[k]), rel=1e-6, abs=1e-6
                ), (name, k)

    paired = AggregationRequest(
        "paired",
        'kind:="small" category:="a"',
        AggregationSpec(
            groups,
            (
                MetricSpec("count", "count", None, None),
                MetricSpec("sum", "sum", "value", None),
            ),
            (),
            50,
        ),
    )
    paired_result = (
        await search.aggregate(AggregateBatchRequest(root, period, (paired,)))
    ).results[0]
    assert paired_result.status == "ready" and len(paired_result.rows) == 1
    assert paired_result.rows[0].values["category"] == "a"
    assert float(str(paired_result.rows[0].values["count"])) == 2
    assert float(str(paired_result.rows[0].values["sum"])) == 3


async def verify_limits(search: Search, root: str, period: AbsoluteTimeRange) -> None:
    """Check group boundaries with concurrent page requests."""
    groups = (GroupingSpec("category", "field", "category", None),)

    def widget(name: str, predicate: str, limit: int) -> AggregationRequest:
        return AggregationRequest(
            name,
            predicate,
            AggregationSpec(
                groups,
                (MetricSpec("count", "count", None, None),),
                (SortSpec("count", "descending"),),
                limit,
            ),
        )

    for n in (1999, 2000, 2001):
        segments = (
            ["base"] + (["2000"] if n >= 2000 else []) + (["2001"] if n >= 2001 else [])
        )
        filter_clause = (
            'kind:="large" segment:in('
            + ",".join(json.dumps(x) for x in segments)
            + ")"
        )
        for limit in (1, 50):
            request = AggregateBatchRequest(
                root,
                period,
                (
                    widget("large", filter_clause, limit),
                    widget("small", 'kind:="small"', 50),
                ),
            )
            batch, page = await asyncio.gather(
                search.aggregate(request),
                search.page(SearchRequest(root, period, 10)),
            )
            result, sibling = batch.results
            assert sibling.status == "ready"
            assert len(page.logs) == 10
            if n > 2000:
                assert (
                    result.status == "error"
                    and result.code == "AGGREGATION_GROUPS_EXCEEDED"
                )
            else:
                assert (
                    result.status == "ready"
                    and len(result.rows) == limit
                    and result.truncated
                )
                assert result.total_groups == n


async def run(base_url: str) -> None:
    """Compare grouped results with native stats and exercise the result budget."""
    url = urlsplit(base_url)
    if (
        url.scheme != "http"
        or url.hostname not in {"127.0.0.1", "localhost", "::1"}
        or url.port != 19428
        or url.username
        or url.password
        or url.path not in {"", "/"}
        or url.query
        or url.fragment
    ):
        raise ValueError("Only a disposable loopback HTTP endpoint is allowed")
    label = f"vui-req60-{uuid4()}"
    start = datetime.now(UTC).replace(second=0, microsecond=0) - timedelta(minutes=2)
    end = start + timedelta(minutes=1)
    rows = [
        {
            "_time": start.isoformat(),
            "fixture": label,
            "kind": "large",
            "category": f"v{index:04d}",
            "segment": "base" if index < 1999 else str(index + 1),
            "_msg": "synthetic",
        }
        for index in range(2001)
    ]
    for index, category in enumerate(("a", "a", "b", "", "127.0.0.1", "12.5")):
        rows.append(
            {
                "_time": start.isoformat(),
                "fixture": label,
                "kind": "small",
                "category": category,
                "sub": str(index % 2),
                "value": str(index + 1),
                "_msg": "synthetic",
            }
        )
    rows.append(
        {
            "_time": start.isoformat(),
            "fixture": label,
            "kind": "small",
            "sub": "0",
            "value": "7",
            "_msg": "synthetic",
        }
    )
    async with httpx.AsyncClient(
        base_url=base_url, timeout=20, trust_env=False
    ) as client:
        response = await client.post(
            "/insert/jsonline",
            content="\n".join(json.dumps(row) for row in rows),
            headers={"Content-Type": "application/stream+json"},
        )
        response.raise_for_status()
        root = f'fixture:="{label}"'

        async def native(query: str) -> list[dict[str, str]]:
            response = await client.post("/select/logsql/query", data={"query": query})
            response.raise_for_status()
            return [json.loads(line) for line in response.text.splitlines() if line]

        for _ in range(50):
            count = await native(root + " | stats count() as n")
            if count and int(count[0]["n"]) == len(rows):
                break
            await asyncio.sleep(0.2)
        else:
            raise AssertionError("Synthetic events were not indexed")

        adapter = VictoriaLogsClient(client)
        search = Search(client=adapter, aggregate_client=adapter)
        period = AbsoluteTimeRange(start, end)
        try:
            await verify_metrics(search, root, period, native)
            await verify_limits(search, root, period)
        finally:
            await search.aclose()


@pytest.mark.skipif(
    "VUI_AGGREGATION_TEST_URL" not in os.environ,
    reason="requires isolated synthetic VictoriaLogs",
)
def test_dynamic_grouping_against_victorialogs() -> None:
    """Verify native metrics, boundary counts and concurrent page access."""
    asyncio.run(run(os.environ["VUI_AGGREGATION_TEST_URL"]))
