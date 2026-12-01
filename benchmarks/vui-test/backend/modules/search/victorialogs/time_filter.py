"""Constrain hits before upstream histogram bucket alignment."""


def constrain_hits_query(query: str, start: str, end: str) -> str:
    """Apply exact half-open bounds to the filter stage without changing pipes."""
    index = _first_pipe(query)
    head = query[:index].strip() if index is not None else query.strip()
    tail = f" {query[index:]}" if index is not None else ""
    return f"({head}) AND _time:[{start},{end}){tail}"


def _first_pipe(query: str) -> int | None:
    """Locate a pipeline separator outside quoted and escaped field values."""
    quote: str | None = None
    escaped = False
    for index, character in enumerate(query):
        if escaped:
            escaped = False
        elif character == "\\":
            escaped = True
        elif quote is not None:
            if character == quote:
                quote = None
        elif character in {'"', "'", "`"}:
            quote = character
        elif character == "|":
            return index
    return None
