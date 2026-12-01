"""Parse VictoriaLogs-specific response structures."""

from modules.search.streams import STREAM_ID, STREAM_LIMIT, StreamSummary
from modules.search.victorialogs.errors import VictoriaLogsError


def parse_stream_rows(rows: list[dict]) -> tuple[StreamSummary, ...]:
    """Reject incomplete or malformed native catalogues without exposing rows."""
    if len(rows) > STREAM_LIMIT:
        raise VictoriaLogsError(
            "STREAM_CATALOG_TOO_LARGE",
            "Source contains more than 1000 streams",
        )
    streams: dict[str, StreamSummary] = {}
    for row in rows:
        identifier, name = row.get("_stream_id"), row.get("_stream")
        if not isinstance(identifier, str) or STREAM_ID.fullmatch(identifier) is None:
            raise VictoriaLogsError(
                "UPSTREAM_PROTOCOL_ERROR",
                "Invalid native stream identifier",
            )
        if (
            not isinstance(name, str)
            or not name.startswith("{")
            or not name.endswith("}")
        ):
            raise VictoriaLogsError(
                "UPSTREAM_PROTOCOL_ERROR",
                "Invalid native stream label",
            )
        identifier = identifier.lower()
        if identifier in streams:
            raise VictoriaLogsError(
                "UPSTREAM_PROTOCOL_ERROR",
                "Duplicate native stream identifier",
            )
        streams[identifier] = StreamSummary(id=identifier, name=name)
    return tuple(streams.values())
