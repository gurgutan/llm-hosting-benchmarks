"""Verify native stream discovery transport, limits and lifecycle behavior."""

import asyncio
import json
from datetime import datetime
from urllib.parse import parse_qs

import httpx
import pytest
from asgi_app import create_app

from modules.search.errors import SearchError
from modules.search.service import Search
from modules.search.streams import STREAM_LIMIT
from modules.search.victorialogs.client import VictoriaLogsClient

NATIVE_ID = "0" * 48


def test_native_catalogue_transport_and_labels() -> None:
    """Discover exact label-ID pairs using bounded tenant-authenticated requests."""

    async def run() -> None:
        def respond(request: httpx.Request) -> httpx.Response:
            assert request.url.path == "/select/logsql/query"
            assert request.headers["AccountID"] == "12"
            assert request.headers["ProjectID"] == "34"
            assert request.headers["Authorization"].startswith("Basic ")
            body = parse_qs(request.content.decode())
            assert body["query"] == ["* | uniq by (_stream_id, _stream) limit 1001"]
            assert body["limit"] == ["1001"]
            assert body["timeout"] == ["8s"]
            start = datetime.fromisoformat(body["start"][0])
            end = datetime.fromisoformat(body["end"][0])
            assert start.tzinfo is not None and end.tzinfo is not None
            assert (end - start).total_seconds() == 96 * 3600
            return httpx.Response(
                200,
                content=json.dumps(
                    {
                        "_stream_id": NATIVE_ID,
                        "_stream": '{app="api",env="test"}',
                    }
                )
                + "\n",
            )

        async with httpx.AsyncClient(
            base_url="http://source",
            auth=("u", "p"),
            transport=httpx.MockTransport(respond),
        ) as source:
            search = Search(VictoriaLogsClient(source, "12", "34"))
            async with httpx.AsyncClient(
                base_url="http://test",
                transport=httpx.ASGITransport(
                    app=create_app(search),
                ),
            ) as client:
                response = await client.get("/api/v1/streams")
            assert response.status_code == 200
            assert response.json()["streams"] == [
                {
                    "id": NATIVE_ID,
                    "name": '{app="api",env="test"}',
                }
            ]

    asyncio.run(run())


@pytest.mark.parametrize(
    ("content", "code"),
    [
        (b"not-json", "UPSTREAM_PROTOCOL_ERROR"),
        (b"{}", "UPSTREAM_PROTOCOL_ERROR"),
        (
            json.dumps({"_stream_id": "legacy", "_stream": "{}"}).encode(),
            "UPSTREAM_PROTOCOL_ERROR",
        ),
        (
            json.dumps({"_stream_id": NATIVE_ID, "_stream": None}).encode(),
            "UPSTREAM_PROTOCOL_ERROR",
        ),
        (
            (json.dumps({"_stream_id": NATIVE_ID, "_stream": "{}"}) + "\n").encode()
            * 2,
            "UPSTREAM_PROTOCOL_ERROR",
        ),
        (b"x" * 513, "UPSTREAM_RESPONSE_TOO_LARGE"),
    ],
)
def test_malformed_catalogue_fails_closed(content: bytes, code: str) -> None:
    """Never return a partial or fabricated catalogue on malformed source data."""

    async def run() -> None:
        async with httpx.AsyncClient(
            base_url="http://source",
            transport=httpx.MockTransport(
                lambda _: httpx.Response(200, content=content),
            ),
        ) as client:
            with pytest.raises(SearchError) as caught:
                await VictoriaLogsClient(client, max_response_bytes=512).query_streams(
                    8
                )
            assert caught.value.code == code

    asyncio.run(run())


def test_catalogue_overflow_and_empty() -> None:
    """Distinguish a truly empty source from a catalogue exceeding the bound."""

    async def run() -> None:
        content = "\n".join(
            json.dumps({"_stream_id": f"{i:048x}", "_stream": "{}"})
            for i in range(STREAM_LIMIT + 1)
        )
        async with httpx.AsyncClient(
            base_url="http://source",
            transport=httpx.MockTransport(
                lambda _: httpx.Response(200, content=content),
            ),
        ) as client:
            adapter = VictoriaLogsClient(client)
            with pytest.raises(SearchError, match="more than 1000") as caught:
                await adapter.query_streams(8)
            assert caught.value.code == "STREAM_CATALOG_TOO_LARGE"
            content = ""
            assert await adapter.query_streams(8) == ()

    asyncio.run(run())


@pytest.mark.parametrize(
    ("status", "code"),
    [
        (401, "UPSTREAM_AUTH_ERROR"),
        (429, "UPSTREAM_OVERLOADED"),
        (500, "UPSTREAM_UNAVAILABLE"),
    ],
)
def test_catalogue_http_failures(status: int, code: str) -> None:
    """Preserve stable upstream error contracts for catalogue discovery."""

    async def run() -> None:
        async with httpx.AsyncClient(
            base_url="http://source",
            transport=httpx.MockTransport(
                lambda _: httpx.Response(status, text="private upstream body"),
            ),
        ) as client:
            with pytest.raises(SearchError) as caught:
                await VictoriaLogsClient(client).query_streams(8)
            assert caught.value.code == code
            assert "private" not in str(caught.value)

    asyncio.run(run())


def test_catalogue_timeout_releases_shared_capacity() -> None:
    """Cancel timed-out discovery and permit the next queued source request."""

    async def run() -> None:
        blocked = True

        async def respond(_: httpx.Request) -> httpx.Response:
            if blocked:
                await asyncio.Event().wait()
            return httpx.Response(200, content="")

        async with httpx.AsyncClient(
            base_url="http://source",
            transport=httpx.MockTransport(
                respond,
            ),
        ) as client:
            adapter = VictoriaLogsClient(client, max_concurrent=1)
            search = Search(adapter, overall_timeout_seconds=0.01)
            with pytest.raises(SearchError) as caught:
                await search.streams()
            assert caught.value.code == "SEARCH_TIMEOUT"
            blocked = False
            assert (await search.streams()).streams == []

    asyncio.run(run())
