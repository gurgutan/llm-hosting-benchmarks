"""Verify source authorization through the enabled production HTTP stack."""

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import httpx
import pytest
from asgi_app import InjectedApplication, create_app
from django.conf import settings
from lamb.middleware import db as db_middleware
from test_singleflight_search import GateBackend
from test_sources import SourceAdapter

from modules.auth import middleware
from modules.auth.policy import Permission
from modules.auth.sessions import Actor
from modules.search import registry as registry_module
from modules.search.registry import (
    ManagedSearchRegistry,
    SearchRegistration,
    SearchRegistry,
)
from modules.search.service import Search
from modules.search.source_config import RuntimeConfig

CLOCK = datetime(2026, 9, 7, 10, 0, tzinfo=UTC)
HEADERS = {"X-VUI-Request": "1"}
OPERATIONS = [
    ("GET", "/api/v1/streams", "streams"),
    ("POST", "/api/v1/search", "execute"),
    ("POST", "/api/v1/search/export", "execute"),
    ("POST", "/api/v1/search/page", "page"),
    ("POST", "/api/v1/search/hits", "hits"),
    ("POST", "/api/v1/search/context", "context"),
    ("POST", "/api/v1/search/fields", "fields"),
    ("POST", "/api/v1/search/field-values", "field_values"),
    ("POST", "/api/v1/search/aggregate", "aggregate"),
]


def request_data(path: str, source_id: str) -> dict:
    """Build a valid synthetic payload for each source-bound operation."""
    common = {
        "source_id": source_id,
        "query": "*",
        "time_range": {"type": "relative", "duration": "15m"},
    }
    if path.endswith("/hits"):
        common["time_range"] = {
            "type": "absolute",
            "start": "2026-09-07T09:45:00Z",
            "end": "2026-09-07T10:00:00Z",
        }
    if path.endswith("/context"):
        return {
            "source_id": source_id,
            "query": "*",
            "event_time": "2026-09-07T10:00:00Z",
        }
    if path.endswith("/field-values"):
        common["field"] = "level"
    if path.endswith("/aggregate"):
        common["widgets"] = [
            {
                "widget_id": "count",
                "data": {"metrics": [{"id": "count", "aggregator": "count"}]},
            }
        ]
    return common


@dataclass
class State:
    """Keep independently mutable synthetic identity and grants."""

    actor: Actor | None
    grants: set[str]
    grant_queries: list[dict]
    revision_reads: int = 0


class FakeDatabase:
    """Simulate primary reads while keeping real SQL construction and views."""

    def __init__(self, state: State) -> None:
        self.state = state

    async def scalar(self, statement):
        """Return the activated search configuration revision."""
        assert "vui_search_settings" in str(statement)
        self.state.revision_reads += 1
        return 1

    async def scalars(self, statement):
        """Return this request's current grants for the queried actor."""
        parameters = statement.compile().params
        self.state.grant_queries.append(parameters)
        assert self.state.actor is not None
        assert self.state.actor.user_id in parameters.values()
        return SimpleNamespace(all=lambda: sorted(self.state.grants))

    async def rollback(self):
        """Complete the read-only request transaction."""


@dataclass
class Harness:
    """Provide the production ASGI stack and observable search services."""

    state: State
    manager: ManagedSearchRegistry
    app: InjectedApplication
    allowed_spies: dict[str, AsyncMock]
    restricted_spies: dict[str, AsyncMock]
    search: Search

    @asynccontextmanager
    async def client(self) -> AsyncIterator[httpx.AsyncClient]:
        """Release the managed registry after each HTTP scenario."""
        try:
            async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=self.app),
                base_url="http://testserver",
            ) as client:
                yield client
        finally:
            await self.manager.aclose()


@pytest.fixture
def harness_factory(monkeypatch):
    """Replace only primary storage and external source adapter seams."""
    monkeypatch.setattr(settings, "ROOT_URLCONF", "vui.urls")
    monkeypatch.setattr(settings, "VUI_AUTH_ENABLED", True)
    monkeypatch.setattr(settings, "VUI_AUTH_ORIGIN", "http://testserver")

    def build(gate: GateBackend | None = None) -> Harness:
        actor = Actor(
            user_id=uuid4(),
            session_id=uuid4(),
            login="synthetic",
            display_name="Synthetic",
            provider="local",
            permissions=frozenset({Permission.SEARCH_READ, Permission.SEARCH_EXPORT}),
        )
        state = State(actor, {"allowed"}, [])

        @asynccontextmanager
        async def fake_db_context(**_kwargs):
            yield FakeDatabase(state)

        async def actor_from_access(_db, _token):
            return state.actor

        monkeypatch.setattr(db_middleware, "lamb_db_context", fake_db_context)
        monkeypatch.setattr(middleware, "actor_from_access", actor_from_access)
        monkeypatch.setattr(
            registry_module,
            "load_runtime",
            AsyncMock(return_value=RuntimeConfig(1, (), {})),
        )
        search = Search(
            gate or SourceAdapter(), source_id="allowed", clock=lambda: CLOCK
        )
        restricted = Search(
            SourceAdapter(), source_id="restricted", clock=lambda: CLOCK
        )
        searches = [search, restricted]
        spies = []
        for item in searches:
            methods = {}
            for method in {operation for _, _, operation in OPERATIONS}:
                spy = AsyncMock(wraps=getattr(item, method))
                monkeypatch.setattr(item, method, spy)
                methods[method] = spy
            spies.append(methods)
        catalogue = SearchRegistry(
            (
                SearchRegistration("allowed", "Allowed", search),
                SearchRegistration("restricted", "Restricted", restricted),
            )
        )

        @asynccontextmanager
        async def open_registry(_config):
            try:
                yield catalogue
            finally:
                for item in searches:
                    await item.aclose()

        manager = ManagedSearchRegistry(open_registry)
        app = create_app()
        app.state.managed_search_registry = manager
        return Harness(state, manager, app, spies[0], spies[1], search)

    return build


async def send(client: httpx.AsyncClient, method: str, path: str, source_id: str):
    """Send a valid request to one source-bound operation."""
    if method == "GET":
        return await client.get(path, params={"source_id": source_id}, headers=HEADERS)
    return await client.post(path, json=request_data(path, source_id), headers=HEADERS)


def assert_no_search(harness: Harness) -> None:
    """Check that authorization occurred before selecting either service."""
    for spies in (harness.allowed_spies, harness.restricted_spies):
        for spy in spies.values():
            spy.assert_not_awaited()


@pytest.mark.parametrize(("method", "path", "operation"), OPERATIONS)
def test_each_search_operation_requires_actor_and_source_grant(
    harness_factory, method, path, operation
):
    """Use the production stack for allowed, forbidden and unknown source IDs."""

    async def run():
        harness = harness_factory()
        actor = harness.state.actor
        async with harness.client() as client:
            harness.state.actor = None
            no_session = await send(client, method, path, "allowed")
            assert no_session.status_code == 401
            assert_no_search(harness)
            assert not harness.state.grant_queries

            harness.state.actor = actor
            forbidden = await send(client, method, path, "restricted")
            missing = await send(client, method, path, "missing")
            assert forbidden.status_code == missing.status_code == 404
            assert forbidden.json() == missing.json()
            assert_no_search(harness)
            assert len(harness.state.grant_queries) == 2

            allowed = await send(client, method, path, "allowed")
            assert allowed.status_code == 200, allowed.text
            assert allowed.json()["source_id"] == "allowed"
            harness.allowed_spies[operation].assert_awaited_once()
            for spy in harness.restricted_spies.values():
                spy.assert_not_awaited()
            assert len(harness.state.grant_queries) == 3

    asyncio.run(run())


@pytest.mark.parametrize(("method", "path", "operation"), OPERATIONS)
def test_each_search_operation_requires_its_functional_action(
    harness_factory, method, path, operation
):
    """Reject missing action rights before registry, grant or Search access."""

    async def run():
        harness = harness_factory()
        assert harness.state.actor is not None
        harness.state.actor = replace(harness.state.actor, permissions=frozenset())
        async with harness.client() as client:
            result = await send(client, method, path, "allowed")
            assert result.status_code == 403
            assert result.json()["error_details"]["code"] == "AUTH_FORBIDDEN"
            assert harness.state.revision_reads == 0
            assert not harness.state.grant_queries
            assert_no_search(harness)

    asyncio.run(run())


def test_catalogue_filters_sources_and_reselects_or_removes_default(harness_factory):
    """Filter discovery, including the default, with the actor's current grants."""

    async def run():
        harness = harness_factory()
        async with harness.client() as client:
            visible = await client.get("/api/v1/sources")
            assert visible.status_code == 200
            assert visible.json()["sources"] == [{"id": "allowed", "name": "Allowed"}]
            assert visible.json()["default_source_id"] == "allowed"
            harness.state.grants = {"restricted"}
            other = await client.get("/api/v1/sources")
            assert other.json()["sources"] == [
                {"id": "restricted", "name": "Restricted"}
            ]
            assert other.json()["default_source_id"] == "restricted"
            harness.state.grants.clear()
            empty = await client.get("/api/v1/sources")
            assert empty.status_code == 200
            assert empty.json()["sources"] == []
            assert empty.json()["default_source_id"] is None
            assert_no_search(harness)

    asyncio.run(run())


def test_export_requires_a_separate_permission(harness_factory):
    """Allow the same source for reading but deny export before touching Search."""

    async def run():
        harness = harness_factory()
        assert harness.state.actor is not None
        harness.state.actor = replace(
            harness.state.actor, permissions=frozenset({Permission.SEARCH_READ})
        )
        async with harness.client() as client:
            denied = await send(client, "POST", "/api/v1/search/export", "allowed")
            assert denied.status_code == 403
            assert_no_search(harness)
            assert harness.state.revision_reads == 0
            allowed = await send(client, "POST", "/api/v1/search", "allowed")
            assert allowed.status_code == 200
            harness.allowed_spies["execute"].assert_awaited_once()

    asyncio.run(run())


def test_revoked_source_cannot_join_unfinished_read(harness_factory):
    """Recheck a grant before a later request can subscribe to shared work."""

    async def run():
        gate = GateBackend()
        harness = harness_factory(gate)
        payload = request_data("/api/v1/search/page", "allowed")
        payload["time_range"] = {
            "type": "absolute",
            "start": "2026-09-07T09:45:00Z",
            "end": "2026-09-07T10:00:00Z",
        }
        async with harness.client() as client:
            first = asyncio.create_task(
                client.post("/api/v1/search/page", json=payload, headers=HEADERS)
            )
            try:
                async with asyncio.timeout(3):
                    assert await gate.started.get() == "query"
                assert len(gate.logs) == 1
                assert harness.search._singleflight.inflight_count == 1
                assert (
                    sum(
                        item.subscribers
                        for item in harness.search._singleflight._entries.values()
                    )
                    == 1
                )
                harness.state.grants.clear()
                second = await client.post(
                    "/api/v1/search/page", json=payload, headers=HEADERS
                )
                assert second.status_code == 404
                assert len(gate.logs) == 1
                assert harness.allowed_spies["page"].await_count == 1
                assert (
                    sum(
                        item.subscribers
                        for item in harness.search._singleflight._entries.values()
                    )
                    == 1
                )
            finally:
                gate.release.set()
            result = await first
            assert result.status_code == 200
            assert result.json()["source_id"] == "allowed"

    asyncio.run(run())
