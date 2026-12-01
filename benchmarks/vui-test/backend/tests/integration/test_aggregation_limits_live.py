"""Verify relaxed limits against disposable VictoriaLogs on localhost:19428."""

import asyncio
import json
import os
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import httpx
import pytest

from modules.search.aggregation.contracts import (
    AggregationRequest,
    AggregationSpec,
    GroupingSpec,
    MetricSpec,
)
from modules.search.contracts import AbsoluteTimeRange, AggregateBatchRequest
from modules.search.service import Search
from modules.search.victorialogs.client import VictoriaLogsClient


def fixture(label: str, start: datetime) -> list[dict[str, str]]:
    """Create 600 categories and two complete 180-minute series."""
    rows = [
        {
            "_time": start.isoformat(),
            "fixture": label,
            "kind": "field",
            "category": f"v{index}",
            "_msg": "synthetic",
        }
        for index in range(600)
    ]
    rows.extend(
        {
            "_time": (start + timedelta(minutes=index)).isoformat(),
            "fixture": label,
            "kind": "time",
            "service": service,
            "_msg": "synthetic",
        }
        for index in range(180)
        for service in ("a", "b")
    )
    return rows


async def insert_fixture(
    client: httpx.AsyncClient, label: str, start: datetime
) -> None:
    """Wait until every synthetic event is queryable."""
    rows = fixture(label, start)
    response = await client.post(
        "/insert/jsonline",
        content="\n".join(json.dumps(row) for row in rows),
        headers={"Content-Type": "application/stream+json"},
    )
    response.raise_for_status()
    for _ in range(30):
        response = await client.post(
            "/select/logsql/query",
            data={
                "query": f'fixture:="{label}" | stats count() as total',
            },
        )
        response.raise_for_status()
        if json.loads(response.text)["total"] == str(len(rows)):
            return
        await asyncio.sleep(0.2)
    raise AssertionError("Synthetic fixture was not fully indexed")


async def verify(search: Search, label: str, start: datetime, output) -> None:
    """Check public normalized results, truncation, and range edges."""
    metrics = (MetricSpec("count", "count", None, None),)
    groups = (
        GroupingSpec("time", "time", "_time", "1m"),
        GroupingSpec("service", "field", "service", None),
    )
    widgets = [
        AggregationRequest(
            "fields",
            'kind:="field" category:in('
            + ",".join(json.dumps(f"v{i}") for i in range(600))
            + ")",
            AggregationSpec(
                (GroupingSpec("category", "field", "category", None),),
                metrics,
                (),
                500,
            ),
        )
    ]
    widgets.extend(
        AggregationRequest(
            f"time-{index}",
            'kind:="time" service:in("a","b")',
            AggregationSpec(
                order,
                metrics,
                (),
                1,
            ),
        )
        for index, order in enumerate((groups, tuple(reversed(groups))))
    )
    snapshot = await search.aggregate(
        AggregateBatchRequest(
            f'fixture:="{label}"',
            AbsoluteTimeRange(start, start + timedelta(minutes=180)),
            tuple(widgets),
        )
    )
    fields = snapshot.results[0]
    assert fields.status == "ready" and fields.truncated and len(fields.rows) == 500
    for result in snapshot.results[1:]:
        assert result.status == "ready" and not result.truncated
        assert len(result.rows) == 360
        for service in ("a", "b"):
            series = [
                row.values for row in result.rows if row.values["service"] == service
            ]
            assert (
                len(series) == 180
                and sum(int(str(row["count"])) for row in series) == 180
            )
            assert datetime.fromisoformat(str(series[0]["time"])) == start
            assert datetime.fromisoformat(str(series[-1]["time"])) == start + timedelta(
                minutes=179
            )
    output(
        "REQ-24: fields=500/600 truncated; both time orders=360 complete rows, each series=180, range edges retained"
    )


async def run(base_url: str, output) -> None:
    """Use only the disposable local endpoint for synthetic acceptance data."""
    label = f"vui-limits-{uuid4()}"
    start = datetime.now(UTC).replace(second=0, microsecond=0) - timedelta(minutes=180)
    async with httpx.AsyncClient(base_url=base_url, timeout=15) as client:
        await insert_fixture(client, label, start)
        adapter = VictoriaLogsClient(client)
        await verify(
            Search(client=adapter, aggregate_client=adapter), label, start, output
        )


@pytest.mark.skipif(
    "VUI_AGGREGATION_TEST_URL" not in os.environ,
    reason="set VUI_AGGREGATION_TEST_URL to an isolated VictoriaLogs instance",
)
def test_aggregation_limits_against_victorialogs() -> None:
    """Verify bounded aggregation results against the selected test source."""
    asyncio.run(run(os.environ["VUI_AGGREGATION_TEST_URL"], lambda _: None))
