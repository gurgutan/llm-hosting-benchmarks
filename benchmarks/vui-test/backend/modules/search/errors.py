"""Lamb API errors exposed by search endpoints."""

from enum import IntEnum, unique

from lamb.exc import ApiError


@unique
class SearchErrorCode(IntEnum):
    """Reserve stable application error codes for search endpoints."""

    SourceNotFound = 1001
    SourceFailure = 1101


class SourceNotFoundError(ApiError):
    """Report a source identifier missing from the configured catalogue."""

    _status_code = 400
    _app_error_code = SearchErrorCode.SourceNotFound
    _message = "Выбранный источник недоступен"


class SearchError(ApiError):
    """Expose a normalized validation or source failure through Lamb."""

    _app_error_code = SearchErrorCode.SourceFailure

    def __init__(self, code: str, message: str, retryable: bool = False) -> None:
        self.code = code
        self.retryable = retryable
        super().__init__(
            message=message,
            status_code=_status_code(code),
            error_details={"code": code, "retryable": retryable},
        )


class SearchValidationError(SearchError):
    """Report a request that cannot be compiled safely."""


def _status_code(code: str) -> int:
    """Map a normalized search failure to its public HTTP status."""
    if code in {
        "SOURCE_NOT_FOUND",
        "STREAM_SELECTION_INVALID",
        "STREAM_CATALOG_CHANGED",
        "QUERY_TOO_LARGE",
        "INVALID_QUERY",
        "QUERY_RANGE_INVALID",
        "QUERY_RANGE_EXCEEDED",
        "PAGE_OFFSET_EXCEEDED",
        "INVALID_AGGREGATION",
        "INVALID_AGGREGATION_QUERY",
        "AGGREGATION_SCOPE_REQUIRED",
        "AGGREGATION_SERIES_EXCEEDED",
        "AGGREGATION_GROUPS_EXCEEDED",
        "AGGREGATION_ROW_LIMIT_EXCEEDED",
        "AGGREGATION_HEAVY_RANGE_EXCEEDED",
        "AGGREGATION_CARDINALITY_SCOPE_REQUIRED",
        "AGGREGATION_CARDINALITY_EXCEEDED",
        "UNSUPPORTED_PIPELINE_QUERY",
    }:
        return 400
    if code == "UPSTREAM_OVERLOADED":
        return 429
    if code == "UPSTREAM_AUTH_ERROR":
        return 502
    return 503
