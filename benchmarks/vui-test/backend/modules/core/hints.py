"""Shared request validation and serialization helpers."""

from lamb.exc import InvalidBodyStructureError
from lamb.rest.rest_view import RestView
from pydantic import BaseModel, ValidationError


def parse_body[T: BaseModel](view: RestView, model: type[T]) -> T:
    """Validate a JSON request with the selected Pydantic schema."""
    try:
        return model.model_validate(view.parsed_body)
    except ValidationError, ValueError:
        raise InvalidBodyStructureError from None


def response_payload(model: BaseModel, *, exclude_unset: bool = False) -> dict:
    """Convert a Pydantic response while retaining native datetime values."""
    return model.model_dump(mode="python", exclude_unset=exclude_unset)
