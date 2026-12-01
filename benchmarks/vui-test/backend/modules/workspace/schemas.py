"""Validate workspace HTTP request and response payloads."""

from datetime import datetime
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import Field, model_validator

from modules.workspace.contracts import (
    ConfigurationModel,
    Name,
    Positive,
    WorkspaceDocument,
)


class CreateWorkspaceInput(ConfigurationModel):
    """Accept a new workspace configuration."""

    workspace: WorkspaceDocument


class UpdateWorkspaceInput(CreateWorkspaceInput):
    """Require the revision observed by the editing client."""

    revision: Positive


class WorkspacePermissions(ConfigurationModel):
    """Return effective actions for the current user."""

    read: bool
    edit: bool
    share: bool
    delete: bool


class WorkspaceGrant(ConfigurationModel):
    """Identify a recipient and the access level to grant."""

    type: Literal["user", "group"]
    id: Annotated[UUID, Field(strict=False)]
    level: Literal["read", "edit"]


class WorkspaceGrantOutput(WorkspaceGrant):
    """Include recipient labels in an existing assignment."""

    name: str
    provider: str


class WorkspaceAccessInput(ConfigurationModel):
    """Replace all assignments against one observed workspace revision."""

    revision: Positive
    grants: Annotated[list[WorkspaceGrant], Field(max_length=200)]

    @model_validator(mode="after")
    def unique_recipients(self) -> Self:
        """Reject conflicting assignments for one recipient."""
        recipients = {(grant.type, grant.id) for grant in self.grants}
        if len(recipients) != len(self.grants):
            raise ValueError("Duplicate workspace recipient")
        return self


class WorkspaceAccessOutput(ConfigurationModel):
    """Return the owner, current revision, and all assignments."""

    owner_id: UUID
    revision: Positive
    grants: list[WorkspaceGrantOutput]


class WorkspaceRecipient(ConfigurationModel):
    """Describe a known VUI identity eligible for an assignment."""

    type: Literal["user", "group"]
    id: UUID
    name: str
    provider: str


class WorkspaceRecipientsOutput(ConfigurationModel):
    """Return a bounded selection of matching identities."""

    recipients: list[WorkspaceRecipient]


class SavedWorkspaceOutput(ConfigurationModel):
    """Return a committed workspace and its concurrency metadata."""

    id: UUID
    revision: Positive
    created_at: datetime
    updated_at: datetime
    workspace: WorkspaceDocument
    owner_id: UUID | None = None
    owner_name: str | None = None
    access: WorkspacePermissions | None = None


class WorkspaceSummaryOutput(ConfigurationModel):
    """Return catalogue metadata without the stored query configuration."""

    id: UUID
    title: Name
    source_id: Name
    revision: Positive
    created_at: datetime
    updated_at: datetime
    owner_id: UUID | None = None
    owner_name: str | None = None
    access: WorkspacePermissions | None = None


class WorkspaceCatalogOutput(ConfigurationModel):
    """Return the shared workspace catalogue."""

    workspaces: list[WorkspaceSummaryOutput]
