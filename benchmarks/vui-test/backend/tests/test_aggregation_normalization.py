"""Public aggregation normalization contracts for missing numeric data."""

import pytest

from modules.core.types import JsonScalar
from modules.search.aggregation.compiler import compile_aggregation
from modules.search.aggregation.contracts import (
    AggregationRequest,
    AggregationSpec,
    MetricSpec,
)
from modules.search.aggregation.service import normalize_ready


@pytest.mark.parametrize(
    "value", [None, "", "invalid", "NaN", "Inf", "-Inf", float("nan"), float("inf")]
)
def test_missing_numeric_metric_preserves_zero_count(value: JsonScalar) -> None:
    """Represent unavailable numeric results as null without hiding zero events."""
    compiled = compile_aggregation(
        "*",
        AggregationRequest(
            "summary",
            "",
            AggregationSpec(
                (),
                (
                    MetricSpec("count", "count", None, None),
                    MetricSpec("p999", "percentile", "duration", 0.999),
                ),
                (),
                None,
            ),
        ),
    )
    result = normalize_ready(
        "summary", compiled, [{"metric_0": "0", "metric_1": value}]
    )
    assert result.rows[0].values == {"count": 0, "p999": None}
