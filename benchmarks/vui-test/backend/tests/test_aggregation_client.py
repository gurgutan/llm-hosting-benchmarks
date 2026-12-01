"""Contract tests for aggregate VictoriaLogs client operations."""

import asyncio
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from urllib.parse import parse_qs

import httpx
import pytest

from modules.search.contracts import AggregateQuerySpec
from modules.search.errors import SearchError
from modules.search.victorialogs.client import VictoriaLogsClient


def test_query_aggregate_sends_contract_and_parses_json_lines() -> None:
    """Return aggregate rows from the documented query endpoint."""

    async def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/select/logsql/query"
        assert parse_qs(request.content.decode()) == {
            "query": ["service: api | stats count() as metric_0"],
            "start": ["2026-09-03T09:45:00Z"],
            "end": ["2026-09-03T10:00:00Z"],
            "limit": ["3"],
            "timeout": ["6s"],
        }
        return httpx.Response(
            200,
            content=(b'{"metric_0":"10"}\n{"metric_0":"12"}\n'),
        )

    async def run() -> None:
        async with httpx.AsyncClient(
            base_url="https://victorialogs.test",
            transport=httpx.MockTransport(handler),
        ) as client:
            adapter = VictoriaLogsClient(client=client, max_response_bytes=256 * 1024)
            rows = await adapter.query_aggregate(
                AggregateQuerySpec(
                    query="service: api | stats count() as metric_0",
                    start=datetime(2026, 9, 3, 9, 45, tzinfo=UTC),
                    end=datetime(2026, 9, 3, 10, 0, tzinfo=UTC),
                    limit=3,
                    timeout_seconds=6,
                )
            )

        assert rows == [{"metric_0": "10"}, {"metric_0": "12"}]

    asyncio.run(run())


def test_query_aggregate_rejects_invalid_json_lines() -> None:
    """Hide malformed aggregate rows behind the stable protocol error."""

    async def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b'{"metric_0":"10"}\nnot-json\n')

    async def run() -> None:
        async with httpx.AsyncClient(
            base_url="https://victorialogs.test",
            transport=httpx.MockTransport(handler),
        ) as client:
            adapter = VictoriaLogsClient(client=client, max_response_bytes=256 * 1024)
            with pytest.raises(SearchError) as captured:
                await adapter.query_aggregate(
                    AggregateQuerySpec(
                        query="service: api | stats count() as metric_0",
                        start=datetime(2026, 9, 3, 9, 45, tzinfo=UTC),
                        end=datetime(2026, 9, 3, 10, 0, tzinfo=UTC),
                        limit=2,
                        timeout_seconds=6,
                    )
                )

        assert captured.value.code == "UPSTREAM_PROTOCOL_ERROR"

    asyncio.run(run())


def test_query_aggregate_closes_stream_when_cancelled() -> None:
    """Propagate cancellation for aggregate streaming responses."""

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
            adapter = VictoriaLogsClient(client=client, max_response_bytes=256 * 1024)
            task = asyncio.create_task(
                adapter.query_aggregate(
                    AggregateQuerySpec(
                        query="service: api | stats count() as metric_0",
                        start=datetime(2026, 9, 3, 9, 45, tzinfo=UTC),
                        end=datetime(2026, 9, 3, 10, 0, tzinfo=UTC),
                        limit=2,
                        timeout_seconds=6,
                    )
                )
            )
            await stream.started.wait()
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task

        assert stream.closed.is_set()

    asyncio.run(run())
