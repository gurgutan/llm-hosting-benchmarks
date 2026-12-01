"""Validate administrative RBAC commands without echoing submitted values."""

from typing import Annotated, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

Name = Annotated[str, StringConstraints(min_length=1, max_length=128)]
Description = Annotated[str, StringConstraints(max_length=512)]
Password = Annotated[str, StringConstraints(min_length=12, max_length=256)]
Identifier = Annotated[str, StringConstraints(min_length=1, max_length=36)]


class Input(BaseModel):
    """Reject coercion and fields outside the command contract."""

    model_config = ConfigDict(strict=True, extra="forbid")


class Command(Input):
    """Identify one administrative mutation and its target revision."""

    entity: Literal["user", "group", "role"]
    operation: Literal[
        "create", "update", "delete", "reset_password", "set_members", "set_roles"
    ]
    id: Identifier | None = None
    revision: Annotated[int, Field(gt=0)] | None = None
    payload: dict[str, object]

    @model_validator(mode="after")
    def valid_target(self) -> Self:
        """Require target identity and revision exactly when updating an object."""
        if self.operation == "create":
            if self.id is not None or self.revision is not None:
                raise ValueError("Creation cannot have a target or revision")
        elif self.id is None or self.revision is None:
            raise ValueError("An existing target and revision are required")
        return self


class UserCreate(Input):
    """Validate a new local user's profile and initial password."""

    login: Name
    display_name: Name
    password: Password


class UserUpdate(Input):
    """Validate a local user's profile or activation change."""

    display_name: Name | None = None
    is_active: bool | None = None

    @model_validator(mode="after")
    def nonempty(self) -> Self:
        """Require at least one explicit non-null change."""
        if not self.model_fields_set or any(
            getattr(self, field) is None for field in self.model_fields_set
        ):
            raise ValueError("An explicit change is required")
        return self


class PasswordReset(Input):
    """Validate a replacement local password."""

    password: Password


class GroupWrite(Input):
    """Validate a local group's name."""

    name: Name


class RoleWrite(Input):
    """Validate a custom role's description and selected permissions."""

    name: Name
    description: Description
    permissions: list[str]


class MembersWrite(Input):
    """Validate the full membership of a local group."""

    user_ids: list[Identifier]


class RolesWrite(Input):
    """Validate the full direct-role assignment of a user or group."""

    role_ids: list[Identifier]


class Empty(Input):
    """Reject any fields in a payload-less operation."""
