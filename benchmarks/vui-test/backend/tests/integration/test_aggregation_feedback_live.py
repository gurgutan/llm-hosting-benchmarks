"""Verify feedback aggregation against a disposable local VictoriaLogs instance."""

import json
import os
import time
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import httpx
import pytest

from modules.search.aggregation.compiler import compile_aggregation
from modules.search.aggregation.contracts import (
    AggregationRequest,
    AggregationSpec,
    GroupingSpec,
    MetricSpec,
)
from modules.search.contracts import ResolvedTimeRange


def query(client: httpx.Client, expression: str) -> list[dict[str, str]]:
    """Execute one synthetic query and decode the upstream JSON Lines response."""
    response = client.post("/select/logsql/query", data={"query": expression})
    response.raise_for_status()
    return [json.loads(line) for line in response.text.splitlines() if line]


def fixture(label: str) -> list[dict[str, str]]:
    """Create three thousand events spread over one hundred minute buckets."""
    start = datetime.now(UTC).replace(second=0, microsecond=0) - timedelta(minutes=100)
    values = [None, "", "0", "10", "20", "hello"]
    rows: list[dict[str, str]] = []
    for index in range(3000):
        row = {
            "_time": (start + timedelta(minutes=index // 30)).isoformat(),
            "_msg": "synthetic",
            "fixture": label,
        }
        if (value := values[index % len(values)]) is not None:
            row["duration"] = value
        rows.append(row)
    return rows


def verify_percentiles(client: httpx.Client, filter_query: str, output) -> None:
    """Compare both toggle states with native queries and retain the adjacent count."""
    for enabled in (True, False):
        request = AggregationRequest(
            "percentile",
            "",
            AggregationSpec(
                (),
                (
                    MetricSpec("p95", "percentile", "duration", 0.95, enabled),
                    MetricSpec("count", "count", None, None),
                ),
                (),
                None,
            ),
        )
        compiled = compile_aggregation(filter_query, request)
        condition = ' if ("duration":*)' if enabled else ""
        direct = (
            filter_query
            + f' | stats quantile(0.95, "duration"){condition} as metric_0, count() as metric_1'
        )
        actual = query(client, compiled.query)
        assert actual == query(client, direct)
        assert actual[0]["metric_1"] == "3000"
        output(f"percentile exclude_empty={enabled}: native match, count=3000")
    assert (
        query(client, filter_query + ' | stats count() if ("duration":*) as present')[
            0
        ]["present"]
        == "2000"
    )
    assert (
        query(
            client,
            filter_query
            + ' duration:="0" | stats count() if ("duration":*) as present',
        )[0]["present"]
        == "500"
    )
    assert (
        query(
            client,
            filter_query
            + ' duration:="hello" | stats count() if ("duration":*) as present',
        )[0]["present"]
        == "500"
    )


def verify_buckets(client: httpx.Client, filter_query: str, output) -> None:
    """Prove that auto retains the whole one-hundred-bucket synthetic range."""
    request = AggregationRequest(
        "time",
        "",
        AggregationSpec(
            (GroupingSpec("time", "time", "_time", "auto"),),
            (MetricSpec("count", "count", None, None),),
            (),
            None,
        ),
    )
    end = datetime.now(UTC).replace(second=0, microsecond=0)
    compiled = compile_aggregation(
        filter_query, request, ResolvedTimeRange(end - timedelta(seconds=6000), end)
    )
    rows = query(client, compiled.query)
    assert len(rows) == 100
    assert sum(int(row["metric_0"]) for row in rows) == 3000
    scalar = compile_aggregation(
        filter_query,
        AggregationRequest(
            "count", "", AggregationSpec((), request.data.metrics, (), None)
        ),
    )
    assert query(client, scalar.query)[0]["metric_0"] == "3000"
    assert " by " not in scalar.query and " sort " not in scalar.query
    assert (
        query(client, filter_query + ' missing:="none" | stats count() as total')[0][
            "total"
        ]
        == "0"
    )
    output("auto: 100 complete buckets, total/scalar=3000, empty=0")


def run(base_url: str, output) -> None:
    """Insert synthetic data only into the isolated port documented for this smoke."""
    label = f"vui-feedback-{uuid4()}"
    with httpx.Client(base_url=base_url, timeout=15) as client:
        body = "\n".join(json.dumps(row) for row in fixture(label))
        response = client.post(
            "/insert/jsonline",
            content=body,
            headers={"Content-Type": "application/stream+json"},
        )
        response.raise_for_status()
        filter_query = f'fixture:="{label}"'
        for _ in range(30):
            if (
                query(client, filter_query + " | stats count() as total")[0]["total"]
                == "3000"
            ):
                break
            time.sleep(0.2)
        verify_percentiles(client, filter_query, output)
        verify_buckets(client, filter_query, output)


@pytest.mark.skipif(
    "VUI_AGGREGATION_TEST_URL" not in os.environ,
    reason="set VUI_AGGREGATION_TEST_URL to an isolated VictoriaLogs instance",
)
def test_aggregation_feedback_against_victorialogs() -> None:
    """Verify aggregation semantics against an explicitly selected test source."""
    run(os.environ["VUI_AGGREGATION_TEST_URL"], lambda _: None)
