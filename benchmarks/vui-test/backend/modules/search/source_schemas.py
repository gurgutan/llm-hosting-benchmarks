"""Validate administrative source and search settings without echoing inputs."""

from typing import Annotated, Literal, Self
from uuid import UUID

import httpx
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

from vui.settings import _source_url

Name = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)
]
Secret = Annotated[str, StringConstraints(min_length=1, max_length=1024)]
Tenant = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=256)
]
PositiveInt = Annotated[int, Field(gt=0)]
NonnegativeInt = Annotated[int, Field(ge=0)]
PositiveFloat = Annotated[float, Field(gt=0, allow_inf_nan=False)]


class StrictInput(BaseModel):
    """Reject undeclared fields and implicit input type coercions."""

    model_config = ConfigDict(strict=True, extra="forbid")


class SourceCreate(StrictInput):
    """Accept a new source without accepting an existing source identity."""

    name: Name
    base_url: str
    auth_kind: Literal["none", "basic"]
    login: Secret | None = Field(default=None, repr=False)
    password: Secret | None = Field(default=None, repr=False)
    account_id: Tenant | None = None
    project_id: Tenant | None = None

    @field_validator("base_url")
    @classmethod
    def validate_url(cls, value: str) -> str:
        """Require an HTTP endpoint without embedded credentials or parameters."""
        try:
            return _source_url(value)
        except httpx.InvalidURL, TypeError, ValueError:
            raise ValueError("invalid source URL") from None

    @model_validator(mode="after")
    def validate_credentials(self) -> Self:
        """Require both parts of basic authentication."""
        if self.auth_kind == "basic" and (not self.login or not self.password):
            raise ValueError("basic credentials required")
        return self


class SourceUpdate(StrictInput):
    """Update display or authentication fields, never the connection identity."""

    name: Name | None = None
    auth_kind: Literal["none", "basic"] | None = None
    login: Secret | None = Field(default=None, repr=False)
    password: Secret | None = Field(default=None, repr=False)

    @field_validator("login", "password", mode="before")
    @classmethod
    def empty_secret_is_unchanged(cls, value: object) -> object:
        """Treat an empty password field as an unchanged stored secret."""
        return None if value == "" else value


class SourceGrants(StrictInput):
    """Replace direct and group grants with explicit known identities."""

    user_ids: list[str] = Field(max_length=10000)
    group_ids: list[str] = Field(max_length=10000)

    @field_validator("user_ids", "group_ids")
    @classmethod
    def validate_ids(cls, values: list[str]) -> list[str]:
        """Canonicalize UUIDs and reject duplicate assignments."""
        normalized = [str(UUID(value)) for value in values]
        if len(set(normalized)) != len(normalized):
            raise ValueError("duplicate grant")
        return normalized


class SearchLimits(StrictInput):
    """Validate the full set of mutable search runtime limits."""

    timeout_seconds: PositiveInt
    max_query_range_seconds: PositiveInt
    max_page_offset: NonnegativeInt
    search_deadline_seconds: PositiveFloat
    count_deadline_seconds: PositiveFloat
    aggregate_deadline_seconds: PositiveFloat
    max_aggregation_buckets: PositiveInt
    max_response_bytes: PositiveInt
    max_concurrent: PositiveInt | None
    max_queued: PositiveInt | None
    max_concurrent_aggregates: PositiveInt | None
    aggregate_max_series: PositiveInt
    aggregate_max_groups: PositiveInt
    heavy_aggregate_max_range_seconds: PositiveInt
    heavy_aggregate_max_concurrent: PositiveInt
    heavy_aggregate_max_queued: PositiveInt

    @model_validator(mode="after")
    def validate_queue(self) -> Self:
        """Keep the common concurrency and queue limits in the same mode."""
        if (self.max_concurrent is None) != (self.max_queued is None):
            raise ValueError("concurrency and queue must be configured together")
        return self


class AdminMutation(StrictInput):
    """Dispatch one optimistic administrative operation."""

    entity: Literal["source", "settings"]
    operation: Literal["create", "update", "delete", "set_grants"]
    id: (
        Annotated[
            str,
            StringConstraints(min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]+$"),
        ]
        | None
    ) = None
    revision: PositiveInt | None = None
    payload: dict[str, object] = Field(default_factory=dict, repr=False)
