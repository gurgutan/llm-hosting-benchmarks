"""Contract tests for the VictoriaLogs client."""

import asyncio
import logging
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from urllib.parse import parse_qs

import httpx
import pytest

from modules.core.observability import render_metrics
from modules.search.contracts import (
    FieldSpec,
    FieldValueSpec,
    HitsSpec,
    QuerySpec,
)
from modules.search.errors import SearchError
from modules.search.victorialogs.client import VictoriaLogsClient


def test_query_logs_sends_contract_and_parses_json_lines() -> None:
    """Return typed events for the documented VictoriaLogs query contract."""

    async def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/select/logsql/query"
        assert request.headers["AccountID"] == "1"
        assert request.headers["ProjectID"] == "2"
        assert request.headers["Authorization"].startswith("Basic ")
        assert parse_qs(request.content.decode()) == {
            "query": ["container_service: api"],
            "start": ["2026-09-03T09:45:00Z"],
            "end": ["2026-09-03T10:00:00Z"],
            "limit": ["2"],
            "timeout": ["8s"],
        }
        return httpx.Response(
            200,
            content=(
                b'{"_time":"2026-09-03T09:59:58Z","_msg":"one"}\n'
                b'{"_time":"2026-09-03T09:59:59Z","_msg":"two"}\n'
            ),
        )

    async def run() -> None:
        async with httpx.AsyncClient(
            base_url="https://victorialogs.test",
            auth=httpx.BasicAuth("operator", "secret"),
            transport=httpx.MockTransport(handler),
        ) as client:
            adapter = VictoriaLogsClient(
                client=client,
                account_id="1",
                project_id="2",
                max_response_bytes=1024,
            )
            events = await adapter.query_logs(
                QuerySpec(
                    query="container_service: api",
                    start=datetime(2026, 9, 3, 9, 45, tzinfo=UTC),
                    end=datetime(2026, 9, 3, 10, 0, tzinfo=UTC),
                    limit=2,
                    timeout_seconds=8,
                )
            )

        assert [event.fields["_msg"] for event in events] == ["one", "two"]

    asyncio.run(run())


def test_query_logs_records_bounded_upstream_metrics(caplog) -> None:
    """Count upstream work and parsed data without recording event contents."""

    async def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b'{"_msg":"private event"}\n')

    async def run() -> None:
        async with httpx.AsyncClient(
            base_url="https://victorialogs.test",
            transport=httpx.MockTransport(handler),
        ) as client:
            adapter = VictoriaLogsClient(client=client)
            await adapter.query_logs(
                QuerySpec(
                    query="*",
                    start=datetime(2026, 9, 3, 9, 45, tzinfo=UTC),
                    end=datetime(2026, 9, 3, 10, 0, tzinfo=UTC),
                    limit=1,
                    timeout_seconds=8,
                )
            )

    caplog.set_level(logging.INFO, logger="modules.search.victorialogs.client")
    asyncio.run(run())
    payload = render_metrics()[0].decode()
    assert 'vui_upstream_requests_total{kind="query",status="success"}' in payload
    assert 'vui_parsed_logs_total{kind="query"}' in payload
    assert "private event" not in payload
    record = next(
        item for item in caplog.records if item.message == "upstream_completed"
    )
    assert record.endpoint_kind == "query"
    assert record.queue_wait_ms >= 0
    assert record.upstream_ms >= 0
    assert "private event" not in caplog.text


def test_query_hits_returns_one_aggregate_series() -> None:
    """Aggregate VictoriaLogs hit groups into the fixed prototype chart."""

    async def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/select/logsql/hits"
        data = parse_qs(request.content.decode())
        assert data["step"] == ["1m"]
        assert data["query"] == [
            "(*) AND _time:[2026-09-03T09:45:00Z,2026-09-03T10:00:00Z)"
        ]
        return httpx.Response(
            200,
            json={
                "hits": [
                    {
                        "fields": {"service": "api"},
                        "timestamps": ["2026-09-03T09:59:00Z"],
                        "values": [2],
                        "total": 2,
                    },
                    {
                        "fields": {"service": "worker"},
                        "timestamps": ["2026-09-03T09:59:00Z"],
                        "values": [3],
                        "total": 3,
                    },
                ]
            },
        )

    async def run() -> None:
        async with httpx.AsyncClient(
            base_url="https://victorialogs.test",
            transport=httpx.MockTransport(handler),
        ) as client:
            adapter = VictoriaLogsClient(client=client)
            series = await adapter.query_hits(
                HitsSpec(
                    query="*",
                    start=datetime(2026, 9, 3, 9, 45, tzinfo=UTC),
                    end=datetime(2026, 9, 3, 10, 0, tzinfo=UTC),
                    step="1m",
                    timeout_seconds=8,
                )
            )

        assert series.timestamps == (datetime(2026, 9, 3, 9, 59, tzinfo=UTC),)
        assert series.values == (5,)
        assert series.total == 5

    asyncio.run(run())


def test_query_fields_returns_bounded_field_names() -> None:
    """Return field names from the documented lazy autocomplete endpoint."""

    async def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/select/logsql/field_names"
        assert parse_qs(request.content.decode())["limit"] == ["2"]
        return httpx.Response(
            200,
            json={
                "values": [
                    {"value": "_msg", "hits": 20},
                    {"value": "container_service", "hits": 10},
                ]
            },
        )

    async def run() -> None:
        async with httpx.AsyncClient(
            base_url="https://victorialogs.test",
            transport=httpx.MockTransport(handler),
        ) as client:
            adapter = VictoriaLogsClient(client=client)
            fields = await adapter.query_fields(
                FieldSpec(
                    query="*",
                    start=datetime(2026, 9, 3, 9, 45, tzinfo=UTC),
                    end=datetime(2026, 9, 3, 10, 0, tzinfo=UTC),
                    limit=2,
                    timeout_seconds=8,
                )
            )

        assert fields == ("_msg", "container_service")

    asyncio.run(run())


def test_query_field_values_returns_bounded_values_with_hits() -> None:
    """Return documented field-value items without leaking source details."""

    async def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/select/logsql/field_values"
        data = parse_qs(request.content.decode())
        assert data["field"] == ["level"]
        assert data["limit"] == ["3"]
        return httpx.Response(
            200,
            json={
                "values": [
                    {"value": "INFO", "hits": 20},
                    {"value": "ERROR", "hits": 10},
                ]
            },
        )

    async def run() -> None:
        async with httpx.AsyncClient(
            base_url="https://victorialogs.test", transport=httpx.MockTransport(handler)
        ) as client:
            values = await VictoriaLogsClient(client=client).query_field_values(
                FieldValueSpec(
                    "*",
                    datetime(2026, 9, 3, 9, 45, tzinfo=UTC),
                    datetime(2026, 9, 3, 10, 0, tzinfo=UTC),
                    "level",
                    3,
                    8,
                )
            )
        assert [(item.value, item.hits) for item in values] == [
            ("INFO", 20),
            ("ERROR", 10),
        ]

    asyncio.run(run())


def test_query_logs_normalizes_invalid_json_lines() -> None:
    """Expose a stable protocol error without leaking an upstream body."""

    async def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b'{"_msg":"ok"}\nnot-json\n')

    async def run() -> None:
        async with httpx.AsyncClient(
            base_url="https://victorialogs.test",
            transport=httpx.MockTransport(handler),
        ) as client:
            adapter = VictoriaLogsClient(client=client)
            with pytest.raises(SearchError) as captured:
                await adapter.query_logs(
                    QuerySpec(
                        query="*",
                        start=datetime(2026, 9, 3, 9, 45, tzinfo=UTC),
                        end=datetime(2026, 9, 3, 10, 0, tzinfo=UTC),
                        limit=2,
                        timeout_seconds=8,
                    )
                )

        assert captured.value.code == "UPSTREAM_PROTOCOL_ERROR"
        assert "not-json" not in str(captured.value)

    asyncio.run(run())


def test_query_logs_enforces_response_size_limit() -> None:
    """Stop consuming a response after the configured byte limit."""

    async def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b'{"_msg":"too large"}\n')

    async def run() -> None:
        async with httpx.AsyncClient(
            base_url="https://victorialogs.test",
            transport=httpx.MockTransport(handler),
        ) as client:
            adapter = VictoriaLogsClient(client=client, max_response_bytes=8)
            with pytest.raises(SearchError) as captured:
                await adapter.query_logs(
                    QuerySpec(
                        query="*",
                        start=datetime(2026, 9, 3, 9, 45, tzinfo=UTC),
                        end=datetime(2026, 9, 3, 10, 0, tzinfo=UTC),
                        limit=1,
                        timeout_seconds=8,
                    )
                )

        assert captured.value.code == "UPSTREAM_RESPONSE_TOO_LARGE"
        assert captured.value.retryable is False

    asyncio.run(run())


def test_query_logs_stops_at_event_limit() -> None:
    """Never return more events than the application contract allows."""

    async def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            content=b'{"_msg":"one"}\n{"_msg":"two"}\n{"_msg":"three"}\n',
        )

    async def run() -> None:
        async with httpx.AsyncClient(
            base_url="https://victorialogs.test",
            transport=httpx.MockTransport(handler),
        ) as client:
            adapter = VictoriaLogsClient(client=client)
            events = await adapter.query_logs(
                QuerySpec(
                    query="*",
                    start=datetime(2026, 9, 3, 9, 45, tzinfo=UTC),
                    end=datetime(2026, 9, 3, 10, 0, tzinfo=UTC),
                    limit=2,
                    timeout_seconds=8,
                )
            )

        assert [event.fields["_msg"] for event in events] == ["one", "two"]

    asyncio.run(run())


def test_query_logs_normalizes_auth_failure_without_body() -> None:
    """Hide upstream response details behind a stable authentication error."""

    async def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(401, content=b"credential details")

    async def run() -> None:
        async with httpx.AsyncClient(
            base_url="https://victorialogs.test",
            transport=httpx.MockTransport(handler),
        ) as client:
            adapter = VictoriaLogsClient(client=client)
            with pytest.raises(SearchError) as captured:
                await adapter.query_logs(
                    QuerySpec(
                        query="*",
                        start=datetime(2026, 9, 3, 9, 45, tzinfo=UTC),
                        end=datetime(2026, 9, 3, 10, 0, tzinfo=UTC),
                        limit=1,
                        timeout_seconds=8,
                    )
                )

        assert captured.value.code == "UPSTREAM_AUTH_ERROR"
        assert "credential" not in str(captured.value)

    asyncio.run(run())


def test_query_logs_closes_stream_when_cancelled() -> None:
    """Propagate cancellation and close the active upstream response."""

    class SlowStream(httpx.AsyncByteStream):
        def __init__(self) -> None:
            self.started = asyncio.Event()
            self.closed = asyncio.Event()

        async def __aiter__(self) -> AsyncIterator[bytes]:
            self.started.set()
            await asyncio.Event().wait()
            yield b""

        async def aclose(self) -> None:
            self.closed.set()

    stream = SlowStream()

    async def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(200, stream=stream)

    async def run() -> None:
        async with httpx.AsyncClient(
            base_url="https://victorialogs.test",
            transport=httpx.MockTransport(handler),
        ) as client:
            adapter = VictoriaLogsClient(client=client)
            task = asyncio.create_task(
                adapter.query_logs(
                    QuerySpec(
                        query="*",
                        start=datetime(2026, 9, 3, 9, 45, tzinfo=UTC),
                        end=datetime(2026, 9, 3, 10, 0, tzinfo=UTC),
                        limit=1,
                        timeout_seconds=8,
                    )
                )
            )
            await stream.started.wait()
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task

        assert stream.closed.is_set()

    asyncio.run(run())


def test_query_hits_normalizes_timeout() -> None:
    """Expose retryable timeout without leaking transport details."""

    async def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("sensitive upstream timeout", request=request)

    async def run() -> None:
        async with httpx.AsyncClient(
            base_url="https://victorialogs.test",
            transport=httpx.MockTransport(handler),
        ) as client:
            adapter = VictoriaLogsClient(client=client)
            with pytest.raises(SearchError) as captured:
                await adapter.query_hits(
                    HitsSpec(
                        query="*",
                        start=datetime(2026, 9, 3, 9, 45, tzinfo=UTC),
                        end=datetime(2026, 9, 3, 10, 0, tzinfo=UTC),
                        step="1m",
                        timeout_seconds=8,
                    )
                )

        assert captured.value.code == "UPSTREAM_TIMEOUT"
        assert captured.value.retryable is True
        assert "sensitive" not in str(captured.value)

    asyncio.run(run())


def test_query_hits_normalizes_invalid_response_shape() -> None:
    """Hide malformed aggregate details behind the protocol error contract."""

    async def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"unexpected": "upstream detail"})

    async def run() -> None:
        async with httpx.AsyncClient(
            base_url="https://victorialogs.test",
            transport=httpx.MockTransport(handler),
        ) as client:
            adapter = VictoriaLogsClient(client=client)
            with pytest.raises(SearchError) as captured:
                await adapter.query_hits(
                    HitsSpec(
                        query="*",
                        start=datetime(2026, 9, 3, 9, 45, tzinfo=UTC),
                        end=datetime(2026, 9, 3, 10, 0, tzinfo=UTC),
                        step="1m",
                        timeout_seconds=8,
                    )
                )

        assert captured.value.code == "UPSTREAM_PROTOCOL_ERROR"
        assert "unexpected" not in str(captured.value)

    asyncio.run(run())


def test_query_hits_stops_reading_at_response_size_limit() -> None:
    """Close an oversized hits stream before buffering the remaining body."""

    stream = OversizedJsonStream(b'{"hits":[]', b',"padding":"large"}')

    async def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(200, stream=stream)

    async def run() -> None:
        async with httpx.AsyncClient(
            base_url="https://victorialogs.test",
            transport=httpx.MockTransport(handler),
        ) as client:
            adapter = VictoriaLogsClient(client=client, max_response_bytes=16)
            with pytest.raises(SearchError) as captured:
                await adapter.query_hits(
                    HitsSpec(
                        query="*",
                        start=datetime(2026, 9, 3, 9, 45, tzinfo=UTC),
                        end=datetime(2026, 9, 3, 10, 0, tzinfo=UTC),
                        step="1m",
                        timeout_seconds=8,
                    )
                )

        assert captured.value.code == "UPSTREAM_RESPONSE_TOO_LARGE"
        assert stream.read_count == 2
        assert stream.closed.is_set()

    asyncio.run(run())


def test_query_fields_stops_reading_at_response_size_limit() -> None:
    """Close an oversized field-name stream before buffering the remaining body."""

    stream = OversizedJsonStream(b'{"values":[]', b',"padding":"large"}')

    async def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(200, stream=stream)

    async def run() -> None:
        async with httpx.AsyncClient(
            base_url="https://victorialogs.test",
            transport=httpx.MockTransport(handler),
        ) as client:
            adapter = VictoriaLogsClient(client=client, max_response_bytes=16)
            with pytest.raises(SearchError) as captured:
                await adapter.query_fields(
                    FieldSpec(
                        query="*",
                        start=datetime(2026, 9, 3, 9, 45, tzinfo=UTC),
                        end=datetime(2026, 9, 3, 10, 0, tzinfo=UTC),
                        limit=50,
                        timeout_seconds=8,
                    )
                )

        assert captured.value.code == "UPSTREAM_RESPONSE_TOO_LARGE"
        assert stream.read_count == 2
        assert stream.closed.is_set()

    asyncio.run(run())


def test_adapter_limits_concurrent_upstream_calls() -> None:
    """Keep concurrent source operations within the configured process limit."""
    active = 0
    peak = 0
    reached_limit = asyncio.Event()
    release = asyncio.Event()

    async def handler(_: httpx.Request) -> httpx.Response:
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        if active == 4:
            reached_limit.set()
        await release.wait()
        active -= 1
        return httpx.Response(200, json={"hits": []})

    async def run() -> None:
        async with httpx.AsyncClient(
            base_url="https://victorialogs.test",
            transport=httpx.MockTransport(handler),
        ) as client:
            adapter = VictoriaLogsClient(client=client, max_concurrent=4)
            spec = HitsSpec(
                query="*",
                start=datetime(2026, 9, 3, 9, 45, tzinfo=UTC),
                end=datetime(2026, 9, 3, 10, 0, tzinfo=UTC),
                step="1m",
                timeout_seconds=8,
            )
            tasks = [asyncio.create_task(adapter.query_hits(spec)) for _ in range(5)]
            await reached_limit.wait()
            await asyncio.sleep(0)
            assert peak == 4
            release.set()
            await asyncio.gather(*tasks)

    asyncio.run(run())


def test_adapter_can_disable_concurrency_and_queue_limits() -> None:
    """Let every upstream operation start when admission control is disabled."""
    active = 0
    peak = 0
    all_started = asyncio.Event()
    release = asyncio.Event()

    async def handler(_: httpx.Request) -> httpx.Response:
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        if active == 5:
            all_started.set()
        await release.wait()
        active -= 1
        return httpx.Response(200, json={"hits": []})

    async def run() -> None:
        async with httpx.AsyncClient(
            base_url="https://victorialogs.test",
            transport=httpx.MockTransport(handler),
        ) as client:
            adapter = VictoriaLogsClient(
                client=client,
                max_concurrent=None,
                max_queued=None,
            )
            spec = HitsSpec(
                query="*",
                start=datetime(2026, 9, 3, 9, 45, tzinfo=UTC),
                end=datetime(2026, 9, 3, 10, 0, tzinfo=UTC),
                step="1m",
                timeout_seconds=8,
            )
            tasks = [asyncio.create_task(adapter.query_hits(spec)) for _ in range(5)]
            await asyncio.wait_for(all_started.wait(), timeout=1)
            assert peak == 5
            release.set()
            await asyncio.gather(*tasks)

    asyncio.run(run())


class OversizedJsonStream(httpx.AsyncByteStream):
    """Yield an oversized prefix and fail if a consumer keeps reading."""

    def __init__(self, first: bytes, second: bytes) -> None:
        self._first = first
        self._second = second
        self.read_count = 0
        self.closed = asyncio.Event()

    async def __aiter__(self) -> AsyncIterator[bytes]:
        self.read_count += 1
        yield self._first
        self.read_count += 1
        yield self._second
        self.read_count += 1
        raise AssertionError("consumer read beyond the configured size limit")

    async def aclose(self) -> None:
        self.closed.set()
