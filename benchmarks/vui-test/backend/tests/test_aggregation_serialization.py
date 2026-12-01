"""Verify aggregate result counts and backward-compatible API schema."""

import json
from pathlib import Path

import pytest

from modules.core.types import JsonScalar
from modules.search.aggregation.compiler import CompiledAggregation
from modules.search.aggregation.service import normalize_ready
from modules.search.errors import SearchValidationError
from modules.search.schemas import AggregationReadyOutput


@pytest.mark.parametrize("count", [0, 1, 2, 3])
def test_total_groups_counts_rows_before_display_limit(count: int) -> None:
    """Expose the full count alongside unchanged row and truncation fields."""
    compiled = CompiledAggregation(
        widget_id="widget",
        query="",
        row_limit=2,
        fetch_limit=10,
        grouping_sources=(("group", "group"),),
        metric_aliases=(),
        cache_key="",
        time_intervals=(),
    )
    rows: list[dict[str, JsonScalar]] = [{"group": str(index)} for index in range(count)]
    result = AggregationReadyOutput.from_domain(normalize_ready("widget", compiled, rows))
    payload = result.model_dump()
    assert payload["total_groups"] == count
    assert len(payload["rows"]) == min(count, 2)
    assert payload["truncated"] is (count > 2)


def test_openapi_keeps_count_optional_for_older_servers() -> None:
    """Allow older successful responses while documenting a non-negative count."""
    path = Path(__file__).resolve().parents[2] / "docs/generated/openapi.json"
    schema = json.loads(path.read_text())["components"]["schemas"]["AggregationReadyOutput"]
    assert "total_groups" not in schema["required"]
    assert schema["properties"]["total_groups"]["type"] == "integer"
    assert schema["properties"]["total_groups"]["minimum"] == 0


def test_row_limit_error_is_a_validation_error() -> None:
    """Preserve the client-error classification for an invalid row limit."""
    error = SearchValidationError("AGGREGATION_ROW_LIMIT_EXCEEDED", "invalid")
    assert error.status_code == 400
