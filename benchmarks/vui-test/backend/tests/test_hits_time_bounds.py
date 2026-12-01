"""Verify exact hits bounds without changing query pipeline semantics."""

import pytest

from modules.search.victorialogs.time_filter import constrain_hits_query


@pytest.mark.parametrize(
    ("query", "head", "tail"),
    [
        ("*", "*", ""),
        ("service:a OR service:b", "service:a OR service:b", ""),
        ('_msg:"a|b" | filter level:error', '_msg:"a|b"', " | filter level:error"),
        ("_msg:'a|b'", "_msg:'a|b'", ""),
        ("_msg:`a|b`", "_msg:`a|b`", ""),
        (r"_msg:a\|b | rename _time as ts", r"_msg:a\|b", " | rename _time as ts"),
        (r'_msg:"a\"|b" | limit 10', r'_msg:"a\"|b"', " | limit 10"),
    ],
)
def test_hits_bounds_precede_pipelines(query: str, head: str, tail: str) -> None:
    """Preserve OR precedence, quoted pipes, and exact fractional boundaries."""
    start = "2026-09-08T05:32:00.000001Z"
    end = "2026-09-08T05:32:07.555Z"
    assert constrain_hits_query(query, start, end) == (
        f"({head}) AND _time:[{start},{end}){tail}"
    )
