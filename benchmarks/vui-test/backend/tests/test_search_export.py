"""Verify REQ-41 export limits through HTTP and search orchestration."""

import asyncio
import json
from datetime import timedelta
from pathlib import Path

import httpx
import pytest
from asgi_app import create_app
from test_pagination import PagedReader

from modules.search.contracts import RelativeTimeRange, SearchRequest
from modules.search.schemas import SearchRequestInput
from modules.search.service import Search


async def _post_search(reader: PagedReader, **overrides: object) -> httpx.Response:
    transport = httpx.ASGITransport(app=create_app(search=Search(reader)))
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        return await client.post(
            "/api/v1/search",
            json={
                "query": "*",
                "time_range": {"type": "relative", "duration": "15m"},
                **overrides,
            },
        )


@pytest.mark.parametrize(("total", "has_next"), [(10000, False), (10001, True)])
@pytest.mark.parametrize("fail_hits", [False, True])
def test_export_service_sentinel(total: int, has_next: bool, fail_hits: bool) -> None:
    """Distinguish a full export from truncation even when hits fail."""
    reader = PagedReader(total, fail_hits)
    snapshot = asyncio.run(
        Search(reader).execute(
            SearchRequest(
                "*", RelativeTimeRange(timedelta(minutes=15)), 10000, offset=0
            )
        )
    )
    assert len(snapshot.logs) == 10000
    assert snapshot.logs[0].fields == {"row": 0}
    assert snapshot.logs[-1].fields == {"row": 9999}
    assert snapshot.has_next is has_next
    assert snapshot.total_count == (None if fail_hits else total)
    assert bool(snapshot.warnings) is fail_hits
    assert reader.spec is not None
    assert reader.spec.limit == 10001
    assert reader.spec.offset == 0
    assert reader.spec.sort_field == "_time"
    assert reader.spec.sort_direction == "descending"


@pytest.mark.parametrize(("total", "has_next"), [(10000, False), (10001, True)])
@pytest.mark.parametrize("fail_hits", [False, True])
@pytest.mark.parametrize("limit", [10000, 10001, 1000000])
def test_export_http_limit_and_sentinel(
    total: int, has_next: bool, fail_hits: bool, limit: int
) -> None:
    """Accept and cap export limits without exposing the sentinel event."""
    reader = PagedReader(total, fail_hits)
    response = asyncio.run(_post_search(reader, limit=limit, offset=0))
    assert response.status_code == 200
    payload = response.json()
    assert len(payload["logs"]) == 10000
    assert payload["logs"][0] == {"row": 0}
    assert payload["logs"][-1] == {"row": 9999}
    assert payload["has_next"] is has_next
    assert payload["total_count"] == (None if fail_hits else total)
    assert bool(payload["warnings"]) is fail_hits
    assert reader.spec is not None
    assert reader.spec.limit == 10001
    assert reader.spec.offset == 0


@pytest.mark.parametrize("limit", [0, -1, -10001, 0.5, 1.5, 10000.5, None, ""])
def test_export_http_rejects_invalid_limit(limit: object) -> None:
    """Reject invalid limits before clamping or contacting the source."""
    reader = PagedReader(10001, False)
    response = asyncio.run(_post_search(reader, limit=limit, offset=0))
    assert response.status_code == 400
    assert reader.spec is None


@pytest.mark.parametrize("limit", [1, 100, 1000])
def test_export_http_preserves_smaller_limits(limit: int) -> None:
    """Keep explicitly requested smaller pages bounded to their row count."""
    reader = PagedReader(10001, False)
    response = asyncio.run(_post_search(reader, limit=limit, offset=0))
    assert response.status_code == 200
    assert len(response.json()["logs"]) == limit
    assert response.json()["has_next"] is True
    assert reader.spec is not None
    assert reader.spec.limit == limit + 1


def test_search_http_preserves_omitted_defaults() -> None:
    """Keep the legacy default limit and non-paginated request behavior."""
    reader = PagedReader(10001, False)
    response = asyncio.run(_post_search(reader))
    assert response.status_code == 200
    assert len(response.json()["logs"]) == 200
    assert response.json()["has_next"] is False
    assert reader.spec is not None
    assert reader.spec.limit == 200
    assert reader.spec.offset == 0
    assert reader.spec.sort_field is None


def test_export_openapi_describes_accepted_clamp() -> None:
    """Document accepted values rather than an incorrectly rejected maximum."""
    path = Path(__file__).resolve().parents[2] / "docs/generated/openapi.json"
    schemas = json.loads(path.read_text())["components"]["schemas"]
    limit = schemas["SearchRequestInput"]["properties"]["limit"]
    runtime = SearchRequestInput.model_json_schema()["properties"]["limit"]
    assert limit == runtime
    assert limit["type"] == "integer"
    assert limit["minimum"] == 1
    assert limit["default"] == 200
    assert "maximum" not in limit
    assert "above 10000 are accepted and clamped to 10000" in limit["description"]
    assert schemas["ContextRequestInput"]["properties"]["limit"]["maximum"] == 1000
