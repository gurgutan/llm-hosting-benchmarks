"""Verify aggregate filter normalization at LogsQL lexical boundaries."""

import pytest

from modules.search.aggregation.filters import normalize_aggregation_filter
from modules.search.errors import SearchError


@pytest.mark.parametrize(
    "query",
    [
        "options(ignore_global_time_filter=true) *",
        "options(ignore_global_time_filter=false) *",
        'options("ignore_global_time_filter"="1") *',
        "OPTIONS ( concurrency = 2 ) *",
        "# leading comment\noptions # between tokens\n (time_offset=1d) *",
        "options() *",
        "host:in(options(ignore_global_time_filter=true) *)",
    ],
)
def test_aggregation_rejects_unquoted_query_options(query: str) -> None:
    """Keep all query directives outside the supported filter-only subset."""
    with pytest.raises(SearchError) as caught:
        normalize_aggregation_filter(query)
    assert caught.value.code == "UNSUPPORTED_AGGREGATION_QUERY"
    assert not caught.value.retryable


@pytest.mark.parametrize(
    "query",
    [
        '"options(ignore_global_time_filter=true)"',
        "'options(ignore_global_time_filter=true)'",
        "`options(ignore_global_time_filter=true)`",
        '"options" (level:=error)',
        "'options' (level:=error)",
        "`options` (level:=error)",
        'message:="options(ignore_global_time_filter=true)"',
        "myoptions(ignore_global_time_filter=true)",
        "options_enabled:=true",
        "field:=options (level:=error)",
        "/options(ignore_global_time_filter=true)",
        '"prefix"options:=true',
    ],
)
def test_aggregation_preserves_option_text_in_filter_literals(query: str) -> None:
    """Quoted keywords and compound filter terms are not query directives."""
    assert normalize_aggregation_filter(query) == query


@pytest.mark.parametrize(
    ("query", "expected"),
    [
        ("* # trailing comment", "* "),
        ("*# trailing comment", "*"),
        ("# leading comment\nlevel:=error", "\nlevel:=error"),
        ("* # | stats count()\nAND level:=error", "* \nAND level:=error"),
        ("* # options(ignore_global_time_filter=true)", "* "),
        ("* # closing quote `\nAND level:=error", "* \nAND level:=error"),
        ("* # CRLF comment\r\nAND level:=error", "* \nAND level:=error"),
        ("# comment only", ""),
        ("", ""),
        ("* | stats count()", "* | stats count()"),
    ],
)
def test_aggregation_removes_only_active_comments(query: str, expected: str) -> None:
    """Comments cannot swallow compiler pipes or introduce directives."""
    assert normalize_aggregation_filter(query) == expected


@pytest.mark.parametrize(
    "query",
    [
        'message:="a#b"',
        "message:='a#b'",
        "message:=`a#b`",
        r'message:="a\"#b"',
        r"message:='a\'#b'",
        'message:=`a\\` AND "options(ignore_global_time_filter=true)"',
        'message:="a\\\\" AND "# literal"',
        'message:=`a\\"#b`',
        '"a|b"',
        "`a\\` | stats count()",
    ],
)
def test_aggregation_preserves_quote_and_escape_semantics(query: str) -> None:
    """Escapes apply to single and double quotes while backticks remain raw."""
    assert normalize_aggregation_filter(query) == query


def test_raw_backslash_does_not_hide_closing_backtick_or_following_comment() -> None:
    """A raw trailing backslash cannot consume the backtick ending its literal."""
    query = "message:=`a\\` # comment\nAND level:=error"
    assert normalize_aggregation_filter(query) == "message:=`a\\` \nAND level:=error"
