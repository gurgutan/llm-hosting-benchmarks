"""Compose the real HTTP stack over bounded deterministic source scenarios."""

import asyncio
import json
from collections import Counter
from contextlib import asynccontextmanager
from urllib.parse import parse_qs

import httpx
from asgi_app import create_app

from modules.search.service import Search
from modules.search.victorialogs.client import VictoriaLogsClient


async def _settle(task: asyncio.Task):
    """Finish owned cleanup even when the caller receives repeated cancellation."""
    cancelled = False
    while not task.done():
        try:
            await asyncio.shield(task)
        except asyncio.CancelledError:
            cancelled = True
    result = task.result()
    if cancelled:
        raise asyncio.CancelledError
    return result


class DisconnectApplication:
    """Translate transport cancellation to ASGI disconnect and drain dispatches."""

    def __init__(self, application) -> None:
        self.application = application
        self.requests: dict[asyncio.Task, asyncio.Event] = {}

    async def __call__(self, scope, receive, send) -> None:
        owner = asyncio.current_task()
        assert owner is not None
        disconnected = asyncio.Event()
        self.requests[owner] = disconnected

        async def receive_or_disconnect():
            async with asyncio.TaskGroup() as receivers:
                message = receivers.create_task(receive())
                closed = receivers.create_task(disconnected.wait())
                try:
                    await asyncio.wait(
                        (message, closed), return_when=asyncio.FIRST_COMPLETED
                    )
                    return (
                        {"type": "http.disconnect"}
                        if closed.done()
                        else message.result()
                    )
                finally:
                    message.cancel()
                    closed.cancel()

        dispatch = asyncio.create_task(
            self.application(scope, receive_or_disconnect, send)
        )
        try:
            try:
                await asyncio.shield(dispatch)
            except asyncio.CancelledError:
                disconnected.set()
                await _settle(dispatch)
                raise
        finally:
            self.requests.pop(owner, None)

    async def aclose(self) -> None:
        """Disconnect pending callers and observe every owned cleanup result."""
        owners = tuple(self.requests)
        for owner in owners:
            self.requests[owner].set()
            owner.cancel()

        async def finish():
            results = await asyncio.gather(*owners, return_exceptions=True)
            for result in results:
                if isinstance(result, BaseException) and not isinstance(
                    result, asyncio.CancelledError
                ):
                    raise result

        await _settle(asyncio.create_task(finish()))


class SyntheticUpstream:
    """Emulate response shapes and explicit faults without storing query contents."""

    def __init__(self, faults: bool = False) -> None:
        self.faults = faults
        self.calls = 0
        self.active = 0
        self.peak_active = 0
        self.scenarios: Counter = Counter()
        self.transport_limits = {
            "max_concurrent": 4,
            "max_queued": 8 if faults else 128,
        }
        self.search: Search | None = None

    async def __call__(self, request: httpx.Request) -> httpx.Response:
        """Return a deterministic response while accounting for local cleanup."""
        self.calls += 1
        form = parse_qs(request.content.decode())
        query = form["query"][0]
        scenario = "healthy"
        if self.faults and "measurement slow" in query:
            scenario = (
                "distinct_slow" if "measurement key " in query else "duplicate_slow"
            )
        elif self.faults and "measurement overload" in query:
            scenario = "overload"
        self.scenarios[scenario] += 1
        self.active += 1
        self.peak_active = max(self.peak_active, self.active)
        try:
            await asyncio.sleep(0.12 if scenario.endswith("_slow") else 0.002)
            if scenario == "overload":
                return httpx.Response(429)
            if request.url.path == "/select/logsql/hits":
                return httpx.Response(
                    200,
                    json={
                        "hits": [
                            {
                                "timestamps": [form["start"][0]],
                                "values": [2],
                                "total": 2,
                            }
                        ]
                    },
                )
            if request.url.path != "/select/logsql/query":
                return httpx.Response(404)
            if "| stats" in query:
                rows = [
                    {
                        "_time": form["start"][0],
                        "container_service": "api",
                        "metric_0": "1" if "count_uniq(" in query else "2",
                    }
                ]
            else:
                rows = [
                    {
                        "_time": form["start"][0],
                        "_msg": "synthetic request",
                        "container_service": "api",
                        "elapsed_ms": index,
                    }
                    for index in range(2)
                ]
            return httpx.Response(
                200, content="".join(json.dumps(row) + "\n" for row in rows)
            )
        finally:
            self.active -= 1


@asynccontextmanager
async def mock_client(faults: bool = False):
    """Drain Search producers before closing their synthetic transport."""
    upstream = SyntheticUpstream(faults)
    async with httpx.AsyncClient(
        base_url="http://synthetic.test",
        transport=httpx.MockTransport(upstream),
        trust_env=False,
    ) as source:
        adapter = VictoriaLogsClient(
            source,
            max_concurrent=upstream.transport_limits["max_concurrent"],
            max_queued=upstream.transport_limits["max_queued"],
        )
        search = Search(
            adapter,
            overall_timeout_seconds=0.06 if faults else 2,
            count_overall_timeout_seconds=0.06 if faults else 2,
            aggregate_overall_timeout_seconds=0.06 if faults else 2,
        )
        upstream.search = search
        application = DisconnectApplication(create_app(search))
        async with httpx.AsyncClient(
            base_url="http://synthetic.test",
            transport=httpx.ASGITransport(app=application),
            trust_env=False,
        ) as client:
            try:
                yield client, upstream
            finally:
                try:
                    await application.aclose()
                finally:
                    await search.aclose()
