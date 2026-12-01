"""Behavior tests for the Search module interface."""

import asyncio
import logging
from datetime import UTC, datetime, timedelta

from modules.search.contracts import (
    ContextRequest,
    FieldRequest,
    FieldSpec,
    FieldValue,
    FieldValueRequest,
    FieldValueSpec,
    HitsSeries,
    HitsSpec,
    LogEvent,
    QuerySpec,
    RelativeTimeRange,
    SearchRequest,
)
from modules.search.errors import SearchError
from modules.search.service import Search


class FakeVictoriaLogs:
    """Deterministic adapter at the external VictoriaLogs seam."""

    def __init__(self) -> None:
        self.query_spec: QuerySpec | None = None
        self.hits_spec: HitsSpec | None = None

    async def query_logs(self, spec: QuerySpec) -> list[LogEvent]:
        self.query_spec = spec
        return [LogEvent(fields={"_msg": "found"})]

    async def query_hits(self, spec: HitsSpec) -> HitsSeries:
        self.hits_spec = spec
        return HitsSeries(timestamps=(spec.start,), values=(1,), total=1)

    async def query_fields(self, spec: FieldSpec) -> tuple[str, ...]:
        return ()

    async def query_field_values(self, spec: FieldValueSpec) -> tuple[FieldValue, ...]:
        return (FieldValue("INFO", 2), FieldValue("ERROR", 1), FieldValue("DEBUG", 1))


def test_search_resolves_one_time_range_for_logs_and_hits() -> None:
    """Use the same absolute interval for both parts of one search."""

    async def run() -> None:
        adapter = FakeVictoriaLogs()
        search = Search(
            client=adapter,
            clock=lambda: datetime(2026, 9, 3, 10, 0, tzinfo=UTC),
            request_id_factory=lambda: "request-1",
        )
        snapshot = await search.execute(
            SearchRequest(
                query="container_service: api",
                time_range=RelativeTimeRange(duration=timedelta(minutes=15)),
                limit=200,
            )
        )

        assert snapshot.request_id == "request-1"
        assert snapshot.resolved_time_range.start == datetime(
            2026, 9, 3, 9, 45, tzinfo=UTC
        )
        assert snapshot.resolved_time_range.end == datetime(
            2026, 9, 3, 10, 0, tzinfo=UTC
        )
        assert adapter.query_spec is not None
        assert adapter.hits_spec is not None
        assert adapter.query_spec.start == adapter.hits_spec.start
        assert adapter.query_spec.end == adapter.hits_spec.end
        assert adapter.hits_spec.step == "5s"
        assert snapshot.logs[0].fields["_msg"] == "found"
        assert snapshot.hits.total == 1
        assert snapshot.warnings == ()
        assert snapshot.timings_ms.total >= snapshot.timings_ms.logs
        assert snapshot.timings_ms.total >= snapshot.timings_ms.hits

    asyncio.run(run())


def test_search_keeps_logs_when_hits_fail() -> None:
    """Return useful logs with a normalized warning for a failed chart."""

    class FailingHitsVictoriaLogs(FakeVictoriaLogs):
        async def query_hits(self, spec: HitsSpec) -> HitsSeries:
            self.hits_spec = spec
            raise SearchError(
                "UPSTREAM_TIMEOUT",
                "VictoriaLogs did not answer within the allowed time",
                True,
            )

    async def run() -> None:
        search = Search(
            client=FailingHitsVictoriaLogs(),
            clock=lambda: datetime(2026, 9, 3, 10, 0, tzinfo=UTC),
        )
        snapshot = await search.execute(
            SearchRequest(
                query="container_service: api",
                time_range=RelativeTimeRange(duration=timedelta(minutes=15)),
                limit=200,
            )
        )

        assert snapshot.logs[0].fields["_msg"] == "found"
        assert snapshot.hits.timestamps == ()
        assert snapshot.hits.values == ()
        assert snapshot.hits.total == 0
        assert snapshot.warnings[0].code == "UPSTREAM_TIMEOUT"
        assert snapshot.warnings[0].retryable is True

    asyncio.run(run())


def test_context_queries_only_the_event_window() -> None:
    """Load context through one logs query over event time plus or minus five seconds."""

    class ContextVictoriaLogs(FakeVictoriaLogs):
        async def query_hits(self, spec: HitsSpec) -> HitsSeries:
            raise AssertionError("context must not query hits")

    async def run() -> None:
        adapter = ContextVictoriaLogs()
        search = Search(client=adapter, request_id_factory=lambda: "context-1")
        event_time = datetime(2026, 9, 3, 9, 59, 58, tzinfo=UTC)

        snapshot = await search.context(
            ContextRequest(
                query="container_service: api",
                event_time=event_time,
                limit=11,
            )
        )

        assert snapshot.request_id == "context-1"
        assert adapter.query_spec is not None
        assert adapter.query_spec.start == event_time - timedelta(seconds=5)
        assert adapter.query_spec.end == event_time + timedelta(seconds=5)
        assert adapter.query_spec.limit == 11
        assert snapshot.logs[0].fields["_msg"] == "found"

    asyncio.run(run())


def test_fields_resolves_range_and_applies_hard_limit() -> None:
    """Request field names through the bounded source operation."""

    class FieldsVictoriaLogs(FakeVictoriaLogs):
        def __init__(self) -> None:
            super().__init__()
            self.field_spec: FieldSpec | None = None

        async def query_fields(self, spec: FieldSpec) -> tuple[str, ...]:
            self.field_spec = spec
            return ("_msg", "container_service")

    async def run() -> None:
        adapter = FieldsVictoriaLogs()
        search = Search(
            client=adapter,
            clock=lambda: datetime(2026, 9, 3, 10, 0, tzinfo=UTC),
        )
        snapshot = await search.fields(
            FieldRequest(
                query="container_service: api",
                time_range=RelativeTimeRange(duration=timedelta(minutes=15)),
                limit=50,
            )
        )

        assert snapshot.fields == ("_msg", "container_service")
        assert adapter.field_spec is not None
        assert adapter.field_spec.start == datetime(2026, 9, 3, 9, 45, tzinfo=UTC)
        assert adapter.field_spec.limit == 50

    asyncio.run(run())


def test_field_values_fetches_one_extra_item_for_truncation() -> None:
    """Expose a bounded value list without claiming upstream ranking."""

    async def run() -> None:
        adapter = FakeVictoriaLogs()
        search = Search(adapter, clock=lambda: datetime(2026, 9, 3, 10, tzinfo=UTC))
        snapshot = await search.field_values(
            FieldValueRequest("*", RelativeTimeRange(timedelta(minutes=15)), "level", 2)
        )
        assert [item.value for item in snapshot.values] == ["INFO", "ERROR"]
        assert snapshot.truncated is True

    asyncio.run(run())


def test_search_enforces_overall_timeout() -> None:
    """Cancel the whole snapshot when it exceeds the application deadline."""

    class SlowVictoriaLogs(FakeVictoriaLogs):
        async def query_logs(self, spec: QuerySpec) -> list[LogEvent]:
            await asyncio.Event().wait()
            return []

        async def query_hits(self, spec: HitsSpec) -> HitsSeries:
            await asyncio.Event().wait()
            return HitsSeries((), (), 0)

    async def run() -> None:
        search = Search(
            client=SlowVictoriaLogs(),
            overall_timeout_seconds=0.01,
        )
        try:
            await search.execute(
                SearchRequest(
                    query="*",
                    time_range=RelativeTimeRange(duration=timedelta(minutes=15)),
                    limit=200,
                )
            )
        except SearchError as error:
            assert error.code == "SEARCH_TIMEOUT"
            assert error.retryable is True
        else:
            raise AssertionError("search must enforce its overall timeout")

    asyncio.run(run())


def test_search_structured_log_hashes_query(caplog) -> None:
    """Record useful search metadata without writing the raw LogsQL text."""

    async def run() -> None:
        search = Search(
            client=FakeVictoriaLogs(),
            clock=lambda: datetime(2026, 9, 3, 10, 0, tzinfo=UTC),
            request_id_factory=lambda: "request-1",
        )
        await search.execute(
            SearchRequest(
                query="secret_field: private-value",
                time_range=RelativeTimeRange(duration=timedelta(minutes=15)),
                limit=200,
            )
        )

    caplog.set_level(logging.INFO, logger="modules.search.service")
    asyncio.run(run())
    record = next(item for item in caplog.records if item.message == "search_completed")
    assert record.query_hash
    assert record.query_length == len("secret_field: private-value")
    assert record.request_id == "request-1"
    assert record.source_id == "victorialogs"
    assert record.resolved_start
    assert record.resolved_end
    assert "private-value" not in caplog.text
