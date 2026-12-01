"""Compare exact counts with histogram totals on an isolated VictoriaLogs."""

import asyncio
import json
import os
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import httpx
import pytest

from modules.search.contracts import (
    AbsoluteTimeRange,
    AggregateQuerySpec,
    HitsSpec,
    SearchHitsRequest,
    SearchRequest,
)
from modules.search.service import Search
from modules.search.victorialogs.client import VictoriaLogsClient


def fixture(label: str, minute: datetime) -> list[dict[str, str]]:
    """Generate nanosecond boundary events with no production data."""
    prefix = minute.strftime("%Y-%m-%dT%H:%M:")
    suffixes = (
        "00.000000000Z",
        "00.000000001Z",
        "00.000001000Z",
        "01Z",
        "07.554999999Z",
        "07.555000000Z",
        "07.555000001Z",
        "07.555001000Z",
        "08Z",
    )
    return [
        {
            "_time": prefix + suffix,
            "_msg": "synthetic",
            "fixture": label,
            "branch": "a" if index % 2 else "b",
        }
        for index, suffix in enumerate(suffixes)
    ]


async def count(
    adapter: VictoriaLogsClient, query: str, start: datetime, end: datetime
) -> int:
    """Read the native scalar count over the exact interval."""
    rows = await adapter.query_aggregate(
        AggregateQuerySpec(
            query + " | stats count() as total",
            start,
            end,
            1,
            10,
        )
    )
    value = rows[0]["total"]
    assert isinstance(value, (int, str))
    return int(value)


async def insert(
    client: httpx.AsyncClient, adapter: VictoriaLogsClient, label: str, minute: datetime
) -> None:
    """Wait until all synthetic records are searchable before comparisons."""
    body = "\n".join(json.dumps(row) for row in fixture(label, minute)) + "\n"
    response = await client.post(
        "/insert/jsonline",
        content=body,
        headers={"Content-Type": "application/stream+json"},
    )
    response.raise_for_status()
    for _ in range(50):
        if (
            await count(
                adapter, f'fixture:="{label}"', minute, minute + timedelta(minutes=1)
            )
            == 9
        ):
            return
        await asyncio.sleep(0.2)
    raise AssertionError("Synthetic fixture did not become searchable")


async def verify(
    client: httpx.AsyncClient,
    adapter: VictoriaLogsClient,
    query: str,
    start: datetime,
    end: datetime,
    expected: int,
    output,
) -> None:
    """Prove the native expansion control and corrected adapter agree as expected."""
    actual = await count(adapter, query, start, end)
    assert actual == expected, (actual, expected)
    search = Search(adapter)
    requested = AbsoluteTimeRange(start, end)
    page = await search.page(SearchRequest(query, requested, 100))
    snapshot = await search.hits(SearchHitsRequest(query, requested))
    assert len(page.logs) == snapshot.hits.total == expected
    assert page.resolved_time_range == snapshot.resolved_time_range
    for step in ("1s", "5s", "10s", "1m"):
        response = await client.post(
            "/select/logsql/hits",
            data={
                "query": query,
                "start": start.isoformat(),
                "end": end.isoformat(),
                "step": step,
            },
        )
        response.raise_for_status()
        control = sum(group["total"] for group in response.json()["hits"])
        hits = await adapter.query_hits(HitsSpec(query, start, end, step, 10))
        assert hits.total == expected, (step, hits.total, expected)
        assert sum(hits.values) == expected
        if step != "1s":
            assert control > expected, (step, control, expected)
        output(f"step={step}: native hits={control}, adapter hits=count={expected}")


async def run(base_url: str, output) -> None:
    """Insert one unique fixture into an explicitly local disposable server."""
    url = httpx.URL(base_url)
    if url.scheme != "http" or url.host not in ("127.0.0.1", "localhost", "::1"):
        raise ValueError("Use an isolated HTTP server on loopback")
    minute = datetime.now(UTC).replace(second=0, microsecond=0) - timedelta(minutes=2)
    label = f"vui-count-{uuid4()}"
    async with httpx.AsyncClient(base_url=base_url, timeout=15) as client:
        adapter = VictoriaLogsClient(client)
        await insert(client, adapter, label, minute)
        plain = f'fixture:="{label}"'
        query = f"{plain} AND branch:=a OR {plain} AND branch:=b"
        for expression in (plain, query, query + " | filter _msg:synthetic"):
            await verify(
                client,
                adapter,
                expression,
                minute,
                minute + timedelta(seconds=8),
                8,
                output,
            )
            await verify(
                client,
                adapter,
                expression,
                minute + timedelta(microseconds=1),
                minute + timedelta(seconds=7, microseconds=555000),
                3,
                output,
            )
    output("Exact and fractional boundaries, OR filters: all counts consistent")


@pytest.mark.skipif(
    "VUI_COUNT_TEST_URL" not in os.environ,
    reason="set VUI_COUNT_TEST_URL to an isolated VictoriaLogs instance",
)
def test_count_consistency_against_victorialogs() -> None:
    """Compare exact and histogram counts on the selected test source."""
    asyncio.run(run(os.environ["VUI_COUNT_TEST_URL"], lambda _: None))
