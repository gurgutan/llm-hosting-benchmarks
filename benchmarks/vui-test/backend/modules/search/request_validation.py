"""Search-specific request validation and stable range errors."""

from lamb.exc import InvalidBodyStructureError
from lamb.rest.rest_view import RestView
from pydantic import BaseModel, ValidationError

from modules.search.errors import SearchError


def parse_search_body[T: BaseModel](view: RestView, model: type[T]) -> T:
    """Validate a search request and normalize malformed ranges."""
    try:
        return model.model_validate(view.parsed_body)
    except ValidationError as error:
        if _contains_range_error(error):
            raise SearchError(
                "QUERY_RANGE_INVALID", "Query time range is invalid"
            ) from None
        raise InvalidBodyStructureError from None
    except ValueError:
        raise InvalidBodyStructureError from None


def _contains_range_error(error: ValidationError) -> bool:
    """Identify malformed range fields without weakening other body validation."""
    for item in error.errors():
        location = item.get("loc")
        if location and location[0] in {"time_range", "event_time"}:
            return True
        if location:
            continue
        message = str(item.get("msg", "")).lower()
        if any(
            marker in message
            for marker in ("event_time", "time range", "start and end")
        ):
            return True
    return False
