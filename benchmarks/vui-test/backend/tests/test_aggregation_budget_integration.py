"""Exercise finite series budgets against the executed UTC bucket resolution."""

import asyncio
import json
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs

import httpx
import pytest
from asgi_app import create_app

from modules.search.aggregation.budgets import AggregationBudgets
from modules.search.service import Search
from modules.search.streams import StreamCatalog
from modules.search.victorialogs.client import VictoriaLogsClient

START = datetime(2026, 10, 1, tzinfo=UTC)
END = START + timedelta(seconds=6000)
SCOPE = 'service:in("api","worker")'
STREAM_ID = "0" * 47 + "1"


def _payload(
    requested: str = "1s",
    time_first: bool = True,
    query: str = "*",
    filter_clause: str = SCOPE,
    field_name: str = "service",
) -> dict:
    groups = [
        {"id": "time", "kind": "time", "field_name": "_time", "interval": requested},
        {"id": "service", "kind": "field", "field_name": field_name},
    ]
    return {
        "query": query,
        "time_range": {
            "type": "absolute",
            "start": START.isoformat(),
            "end": END.isoformat(),
        },
        "widgets": [
            {
                "widget_id": "budget",
                "filter_clause": filter_clause,
                "data": {
                    "groupings": groups if time_first else list(reversed(groups)),
                    "metrics": [{"id": "count", "aggregator": "count"}],
                    "row_limit": 1,
                },
            }
        ],
    }


def _rows(
    field_name: str = "service", values: tuple[str, ...] = ("api", "worker")
) -> list[dict[str, str]]:
    return [
        {
            "_time": (START + timedelta(seconds=index * 120))
            .isoformat()
            .replace("+00:00", "Z"),
            field_name: value,
            "metric_0": str(series + 1),
        }
        for index in range(50)
        for series, value in enumerate(values)
    ]


async def _post(
    payload: dict,
    rows: list[dict[str, str]],
    max_groups: int = 100,
    max_series: int = 100,
) -> tuple[dict, list[dict[str, list[str]]]]:
    calls: list[dict[str, list[str]]] = []

    def respond(request: httpx.Request) -> httpx.Response:
        calls.append(parse_qs(request.content.decode()))
        response_rows = (
            rows if "stats by" in calls[-1]["query"][0] else [{"metric_0": "1"}]
        )
        return httpx.Response(
            200, content="\n".join(json.dumps(row) for row in response_rows)
        )

    async with httpx.AsyncClient(
        base_url="https://synthetic.test", transport=httpx.MockTransport(respond)
    ) as upstream:
        search = Search(
            VictoriaLogsClient(upstream),
            max_aggregation_buckets=50,
            aggregation_budgets=AggregationBudgets(
                max_groups=max_groups, max_series=max_series
            ),
        )
        async with httpx.AsyncClient(
            base_url="http://test",
            transport=httpx.ASGITransport(app=create_app(search)),
        ) as client:
            response = await client.post("/api/v1/search/aggregate", json=payload)
    assert response.status_code == 200, response.text
    return response.json(), calls


def _assert_ready(payload: dict, requested: str, row_count: int = 100) -> dict:
    assert payload["resolved_time_range"] == {
        "start": START.isoformat().replace("+00:00", "Z"),
        "end": END.isoformat().replace("+00:00", "Z"),
    }
    result = payload["results"][0]
    assert result["status"] == "ready", result
    assert not result["truncated"]
    assert len(result["rows"]) == row_count
    assert result["total_groups"] == row_count
    assert result["time_intervals"] == [
        {
            "grouping_id": "time",
            "requested_interval": requested,
            "resolved_interval": "2m",
            "resolution_reason": "bucket_budget",
            "bucket_count": 50,
        }
    ]
    return result


@pytest.mark.parametrize("requested", ["1s", "auto"])
@pytest.mark.parametrize("time_first", [True, False])
@pytest.mark.parametrize("max_groups", [100, 99])
def test_http_group_budget_uses_coarsened_step_and_exact_boundary(
    requested: str, time_first: bool, max_groups: int
) -> None:
    """Admit actual 50×2 groups, even when the original step exceeds the cap."""
    rows = _rows()
    payload, calls = asyncio.run(
        _post(_payload(requested, time_first), rows, max_groups)
    )
    if max_groups == 99:
        result = payload["results"][0]
        assert result["status"] == "error"
        assert result["code"] == "AGGREGATION_GROUPS_EXCEEDED"
        assert not result["retryable"] and "rows" not in result
        assert len(calls) == 1
        return
    result = _assert_ready(payload, requested)
    assert len(calls) == 1
    form = calls[0]
    assert form["start"] == [START.isoformat().replace("+00:00", "Z")]
    assert form["end"] == [END.isoformat().replace("+00:00", "Z")]
    assert form["limit"] == ["101"]
    assert "_time:2m" in form["query"][0]
    assert SCOPE in form["query"][0]
    assert result["rows"] == [
        {
            "values": {
                "time": row["_time"],
                "service": row["service"],
                "count": int(row["metric_0"]),
            }
        }
        for row in rows
    ]


def test_http_widget_domain_remains_finite_over_workspace_disjunction() -> None:
    """Keep the workspace OR inside its scope and prove the independent filter."""
    query = '_msg:="foo" OR _msg:="bar"'
    payload, calls = asyncio.run(
        _post(
            _payload("auto", query=query, filter_clause=SCOPE + " # categories"),
            _rows(),
        )
    )
    _assert_ready(payload, "auto")
    assert len(calls) == 1
    assert f"({query}) AND ({SCOPE})" in calls[0]["query"][0]
    assert "#" not in calls[0]["query"][0]


def test_http_escaped_field_and_values_survive_proof_compilation_and_rows() -> None:
    """Preserve quote and backslash escapes shared by JSON and Go string literals."""
    field_name = 'service"kind\\path'
    values = ('api"blue\\east', 'worker"green\\west')
    quoted_field = json.dumps(field_name)
    scope = f"{quoted_field}:in({','.join(json.dumps(value) for value in values)})"
    payload, calls = asyncio.run(
        _post(
            _payload("1s", query=scope, filter_clause="", field_name=field_name),
            _rows(field_name, values),
        )
    )
    result = _assert_ready(payload, "1s")
    assert len(calls) == 1
    assert scope in calls[0]["query"][0]
    assert calls[0]["query"][0].count(quoted_field) == 2
    assert {row["values"]["service"] for row in result["rows"]} == set(values)


@pytest.mark.parametrize("source_violation", [False, True])
def test_http_empty_domain_intersection_never_publishes_a_source_category(
    source_violation: bool,
) -> None:
    """A contradictory finite scope costs zero groups and rejects an impossible row."""
    rows = _rows(values=("api",))[:1] if source_violation else []
    payload, calls = asyncio.run(
        _post(
            _payload(query='service:="api"', filter_clause='service:="worker"'),
            rows,
            max_groups=1,
        )
    )
    assert len(calls) == 1
    assert '(service:="api") AND (service:="worker")' in calls[0]["query"][0]
    if source_violation:
        result = payload["results"][0]
        assert result["status"] == "error"
        assert result["code"] == "AGGREGATION_SCOPE_VIOLATION"
        assert not result["retryable"] and "rows" not in result
    else:
        _assert_ready(payload, "1s", row_count=0)


@pytest.mark.parametrize("comment", ["", " # selected finite domain"])
def test_http_selected_streams_keep_the_original_workspace_domain_proof(
    comment: str,
) -> None:
    """Do not lose raw query constraints when a stream union wraps the filter."""
    request = _payload("auto", query=SCOPE + comment, filter_clause="")
    request.update(stream_ids=[STREAM_ID], stream_revision=StreamCatalog().revision)
    payload, calls = asyncio.run(_post(request, _rows()))
    _assert_ready(payload, "auto")
    assert len(calls) == 1
    query = calls[0]["query"][0]
    assert f"({SCOPE}) AND (_stream_id:in({STREAM_ID}))" in query
    assert "#" not in query


@pytest.mark.parametrize("count", [0, 2, 3, 4])
def test_field_rows_are_counted_before_display_limit(count: int) -> None:
    """Report all actual groups and truncate only after the source sort."""
    request = _payload(filter_clause="")
    data = request["widgets"][0]["data"]
    data["groupings"] = [data["groupings"][1]]
    data["row_limit"] = 3
    data["sort"] = [{"target_id": "count", "direction": "descending"}]
    rows = [{"service": f"v{i}", "metric_0": str(count - i)} for i in range(count)]
    payload, calls = asyncio.run(_post(request, rows, max_groups=5))
    result = payload["results"][0]
    assert result["status"] == "ready", result
    assert result["total_groups"] == count
    assert len(result["rows"]) == min(count, 3)
    assert result["truncated"] is (count > 3)
    assert calls[0]["limit"] == ["6"]
    assert calls[0]["query"][0].endswith("sort by (metric_0 desc) limit 6")
    if rows:
        assert result["rows"][0]["values"]["count"] == count


@pytest.mark.parametrize("count", [4, 5, 6])
def test_actual_group_limit_and_sibling_are_independent(count: int) -> None:
    """Exactly G groups succeed; G+1 fails even when only one row is shown."""
    request = _payload(filter_clause="")
    data = request["widgets"][0]["data"]
    data["groupings"] = [data["groupings"][1]]
    data["row_limit"] = 1
    request["widgets"].append(
        {
            "widget_id": "sibling",
            "data": {"metrics": [{"id": "count", "aggregator": "count"}]},
        }
    )
    rows = [{"service": f"v{i}", "metric_0": "1"} for i in range(count)]
    payload, _ = asyncio.run(_post(request, rows, max_groups=5))
    result, sibling = payload["results"]
    if count > 5:
        assert result["code"] == "AGGREGATION_GROUPS_EXCEEDED"
        assert "rows" not in result
    else:
        assert result["status"] == "ready"
        assert result["total_groups"] == count
    assert sibling["status"] == "ready"


@pytest.mark.parametrize("time_first", [True, False])
@pytest.mark.parametrize("count", [1, 2, 3])
def test_series_limit_counts_actual_values(time_first: bool, count: int) -> None:
    """Count actual series independently of their order and time buckets."""
    rows = _rows(values=tuple(f"v{i}" for i in range(count)))
    request = _payload(time_first=time_first, filter_clause="")
    payload, calls = asyncio.run(_post(request, rows, max_groups=200, max_series=2))
    assert len(calls) == 1
    result = payload["results"][0]
    if count > 2:
        assert result["code"] == "AGGREGATION_SERIES_EXCEEDED"
        assert "rows" not in result
    else:
        assert result["status"] == "ready", result
        assert len(result["rows"]) == len(rows)
