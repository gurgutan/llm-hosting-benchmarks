"""Prove finite field domains from a conservative exact-filter subset."""

import json
import re

from modules.search.errors import SearchValidationError
from modules.search.streams import validate_filter

_STRING = r'"(?:[^"\\\x00-\x1f]|\\["\\/bfnrt]|\\u[0-9a-fA-F]{4})*"'
_TERM = re.compile(
    rf"(?P<field>{_STRING}|[A-Za-z_][A-Za-z0-9_.-]*)\s*:\s*"
    rf"(?:=\s*(?P<value>{_STRING})|in\s*\(\s*"
    rf"(?P<values>{_STRING}(?:\s*,\s*{_STRING})*)\s*\))"
)
_SEPARATOR = re.compile(r"\s+(?:AND\s+)?")
_LITERAL = re.compile(_STRING)


def finite_scope(value: str) -> dict[str, frozenset[str]]:
    """Recognize an entire conjunction of literal exact or in filters.

    Unsupported syntax returns no proof. This deliberately does not infer a
    domain from field names or extract apparent constraints from arbitrary
    LogsQL, whose negations, disjunctions or subqueries could widen the scope.
    """
    value = value.strip()
    domains: dict[str, frozenset[str]] = {}
    position = 0
    while position < len(value):
        term = _TERM.match(value, position)
        if term is None:
            return {}
        field = term["field"]
        if field.startswith('"'):
            field = json.loads(field)
        raw_values = term["value"] or term["values"]
        values = frozenset(
            json.loads(item[0]) for item in _LITERAL.finditer(raw_values)
        )
        if not field.endswith("*") and all(_supported_literal(item) for item in values):
            domains[field] = domains.get(field, values) & values
        position = term.end()
        if position == len(value):
            return domains
        separator = _SEPARATOR.match(value, position)
        if separator is None:
            return {}
        position = separator.end()
    return {}


def _supported_literal(value: str) -> bool:
    if not value:
        return True
    # Typed VL blocks canonicalize numeric, IP and timestamp spellings. A raw
    # string intersection cannot safely prove their output domains.
    if value[0].isascii() and value[0].isalpha():
        return True
    try:
        return isinstance(json.loads(value), list)
    except ValueError, TypeError:
        return False


def intersect_scopes(*scopes: str) -> dict[str, frozenset[str]]:
    """Combine independently proven domains from AND-composed query scopes."""
    domains: dict[str, frozenset[str]] = {}
    for scope in scopes:
        for field, values in finite_scope(scope).items():
            domains[field] = domains.get(field, values) & values
    return domains


def require_composable_filter(value: str) -> None:
    """Reject syntax that could escape an AND-composed aggregate filter."""
    if not value.strip():
        return
    try:
        validate_filter(value)
    except ValueError:
        _unsafe_filter()
    quote: str | None = None
    escaped = False
    outside: list[str] = []
    for character in value:
        if quote is not None:
            if escaped:
                escaped = False
            elif character == "\\" and quote != "`":
                escaped = True
            elif character == quote:
                quote = None
            continue
        if character in {'"', "'", "`"}:
            quote = character
            outside.append(" ")
            continue
        outside.append(character)
        if character in {"#", ";", "\\"}:
            _unsafe_filter()
    if re.search(r"\boptions\s*\(", "".join(outside), re.IGNORECASE):
        _unsafe_filter()


def _unsafe_filter() -> None:
    raise SearchValidationError(
        "INVALID_AGGREGATION_QUERY",
        "Aggregation filters require balanced expressions without query options "
        "or trailing separators.",
    )
