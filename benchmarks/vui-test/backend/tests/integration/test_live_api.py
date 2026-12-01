"""Run safe, aggregate-only checks through the local prototype API."""

import os
import ssl
from dataclasses import dataclass
from time import perf_counter

import httpx
import pytest


def _check_response(response: httpx.Response) -> None:
    """Reject HTTP failures before interpreting response contents."""
    response.raise_for_status()


@dataclass(frozen=True, slots=True)
class Scenario:
    """Name one accepted LogsQL smoke scenario."""

    name: str
    query: str


SCENARIOS = (
    Scenario(
        "performance",
        "container_service: api AND container_project: lola AND status_code: *",
    ),
    Scenario(
        "trace",
        "xray: c1c533e4-7e9c-436d-bb73-797d62abe9da AND level:>INFO",
    ),
    Scenario("slow-api", "container_service: api AND elapsed_time:>200"),
    Scenario(
        "nginx-status",
        "container_service: nginx AND request_method: POST "
        "AND NOT response_status: in(200,201)",
    ),
)


def _run(client: httpx.Client, output) -> None:
    """Execute the configured smoke scenarios through the local API."""
    first_event = None
    for scenario in SCENARIOS:
        payload, metrics = _search(client, scenario)
        output(metrics)
        output(_selected_types(scenario.name, payload))
        logs = payload.get("logs")
        if first_event is None and isinstance(logs, list) and logs:
            first_event = logs[0]
    output(_fields(client, SCENARIOS[0].query))
    output(_context(client, SCENARIOS[0].query, first_event))
    output(_aggregate(client, SCENARIOS[0].query, "reference"))
    output(_aggregate(client, SCENARIOS[3].query, "nginx"))


def _search(
    client: httpx.Client,
    scenario: Scenario,
) -> tuple[dict[str, object], str]:
    started = perf_counter()
    response = client.post(
        "/api/v1/search",
        json={
            "query": scenario.query,
            "time_range": {"type": "relative", "duration": "24h"},
            "limit": 200,
        },
    )
    latency_ms = round((perf_counter() - started) * 1000)
    payload = response.json()
    logs = payload.get("logs", [])
    hits = payload.get("hits", {})
    total = hits.get("total", 0) if isinstance(hits, dict) else 0
    return payload, (
        f"{scenario.name}: status={response.status_code} latency_ms={latency_ms} "
        f"bytes={len(response.content)} logs={len(logs)} hits={total}"
    )


def _fields(client: httpx.Client, query: str) -> str:
    response = client.post(
        "/api/v1/search/fields",
        json={
            "query": query,
            "time_range": {"type": "relative", "duration": "24h"},
            "limit": 50,
        },
    )
    payload = response.json()
    return (
        f"fields: status={response.status_code} bytes={len(response.content)} "
        f"count={len(payload.get('fields', []))}"
    )


def _context(
    client: httpx.Client,
    query: str,
    event: object,
) -> str:
    if not isinstance(event, dict) or not isinstance(event.get("_time"), str):
        return "context: skipped=no-event-time"
    response = client.post(
        "/api/v1/search/context",
        json={"query": query, "event_time": event["_time"], "limit": 11},
    )
    payload = response.json()
    return (
        f"context: status={response.status_code} bytes={len(response.content)} "
        f"logs={len(payload.get('logs', []))}"
    )


def _selected_types(name: str, payload: dict[str, object]) -> str:
    logs = payload.get("logs")
    if not isinstance(logs, list) or not logs or not isinstance(logs[0], dict):
        return f"{name}-types: none"
    allowed = (
        "_time",
        "_msg",
        "elapsed_time",
        "status_code",
        "response_status",
        "request_method",
        "xray",
        "level",
    )
    types = [
        f"{field}={type(logs[0][field]).__name__}"
        for field in allowed
        if field in logs[0]
    ]
    return f"{name}-types: {','.join(types)}"


def _aggregate(client: httpx.Client, query: str, name: str) -> str:
    started = perf_counter()
    response = client.post(
        "/api/v1/search/aggregate",
        json={
            "query": query,
            "time_range": {"type": "relative", "duration": "24h"},
            "widgets": [
                {
                    "widget_id": f"{name}-count",
                    "filter_clause": "",
                    "data": {
                        "groupings": [
                            {
                                "id": "time",
                                "kind": "time",
                                "field_name": "_time",
                                "interval": "15m",
                            }
                        ],
                        "metrics": [
                            {
                                "id": "count",
                                "aggregator": "count",
                                "field_name": None,
                                "percentile": None,
                            }
                        ],
                        "sort": [],
                        "row_limit": 96,
                    },
                }
            ],
        },
    )
    latency_ms = round((perf_counter() - started) * 1000)
    payload = response.json()
    results = payload.get("results", []) if isinstance(payload, dict) else []
    states = [item.get("status") for item in results if isinstance(item, dict)]
    rows = sum(
        len(item.get("rows", []))
        for item in results
        if isinstance(item, dict) and isinstance(item.get("rows"), list)
    )
    return f"aggregate-{name}: status={response.status_code} latency_ms={latency_ms} bytes={len(response.content)} states={states} rows={rows}"


@pytest.mark.skipif(
    "VUI_LIVE_TEST_URL" not in os.environ,
    reason="set VUI_LIVE_TEST_URL to a running VUI API",
)
def test_live_api_contract() -> None:
    """Run safe API scenarios against an explicitly selected live deployment."""
    verify = ssl.create_default_context(cafile=os.environ.get("VUI_LIVE_TEST_CA_FILE"))
    with httpx.Client(
        base_url=os.environ["VUI_LIVE_TEST_URL"],
        timeout=15,
        verify=verify,
        event_hooks={"response": [_check_response]},
    ) as client:
        _run(client, lambda _: None)
