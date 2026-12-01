"""Preserve filter literals while excluding aggregate query directives."""

import re

from modules.search.errors import SearchValidationError

_QUERY_OPTIONS = re.compile(r"(?:^|[\s(])options\s*\(", re.IGNORECASE)


def normalize_aggregation_filter(value: str) -> str:
    """Remove comments and reject query options outside quoted filter literals."""
    normalized, unquoted = _filter_parts(value)
    if _QUERY_OPTIONS.search(unquoted):
        raise SearchValidationError(
            "UNSUPPORTED_AGGREGATION_QUERY",
            "Aggregation supports filter expressions without query options",
        )
    return normalized


def _filter_parts(value: str) -> tuple[str, str]:
    """Retain filter text and mask literals without joining adjacent tokens."""
    normalized: list[str] = []
    unquoted: list[str] = []
    quote: str | None = None
    escaped = False
    comment = False
    for character in value:
        if comment:
            if character != "\n":
                continue
            comment = False
        if quote is None and character == "#":
            comment = True
            continue
        normalized.append(character)
        unquoted.append("\0" if quote is not None or character in "\"'`" else character)
        if escaped:
            escaped = False
        elif quote is not None:
            if character == quote:
                quote = None
            elif character == "\\" and quote != "`":
                escaped = True
        elif character in "\"'`":
            quote = character
    return "".join(normalized), "".join(unquoted)
