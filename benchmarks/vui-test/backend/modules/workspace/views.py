"""Lamb views for workspace configurations and assignments."""

import logging
from uuid import UUID

from django.conf import settings
from django.http import HttpResponse
from lamb.exc import InvalidBodyStructureError
from lamb.json import JsonResponse
from lamb.rest.decorators import a_rest_allowed_http_methods
from lamb.rest.rest_view import RestView
from lamb.utils import dpath_value
from lamb.utils.validators import validate_range

from modules.auth.middleware import request_actor
from modules.core.hints import parse_body, response_payload
from modules.workspace.errors import (
    WorkspaceMissingError,
    WorkspaceUnauthenticatedError,
)
from modules.workspace.repository import WorkspaceRepository
from modules.workspace.schemas import (
    CreateWorkspaceInput,
    UpdateWorkspaceInput,
    WorkspaceAccessInput,
    WorkspaceCatalogOutput,
    WorkspaceRecipientsOutput,
)

logger = logging.getLogger(__name__)


def _repository(view, request) -> WorkspaceRepository:
    if not settings.VUI_AUTH_ENABLED:
        return WorkspaceRepository(view.db_session)
    actor = request_actor(request)
    if actor is None:
        raise WorkspaceUnauthenticatedError
    return WorkspaceRepository(view.db_session, actor)


@a_rest_allowed_http_methods(["GET", "POST"])
class WorkspaceCatalogView(RestView):
    """List or create shared workspace configurations."""

    async def get(self, request):
        rows = await _repository(self, request).list()
        return response_payload(
            WorkspaceCatalogOutput(workspaces=rows), exclude_unset=True
        )

    async def post(self, request):
        payload = parse_body(self, CreateWorkspaceInput)
        result = await _repository(self, request).create(payload.workspace)
        return JsonResponse(response_payload(result, exclude_unset=True), status=201)


@a_rest_allowed_http_methods(["GET", "PUT", "DELETE"])
class WorkspaceDetailView(RestView):
    """Read, revise, or delete one workspace configuration."""

    async def get(self, request, identifier: UUID):
        result = await _repository(self, request).get(identifier)
        return response_payload(result, exclude_unset=True)

    async def put(self, request, identifier: UUID):
        payload = parse_body(self, UpdateWorkspaceInput)
        result = await _repository(self, request).update(
            identifier, payload.revision, payload.workspace
        )
        return response_payload(result, exclude_unset=True)

    async def delete(self, request, identifier: UUID):
        revision = dpath_value(
            request.GET,
            "revision",
            int,
            transform=lambda value: validate_range(value, min_value=1),
        )
        await _repository(self, request).delete(identifier, revision)
        return HttpResponse(status=204)


@a_rest_allowed_http_methods(["GET", "PUT"])
class WorkspaceAccessView(RestView):
    """Read or replace the assignments of one owned workspace."""

    async def get(self, request, identifier: UUID):
        if not settings.VUI_AUTH_ENABLED:
            raise WorkspaceMissingError
        result = await _repository(self, request).get_access(identifier)
        return response_payload(result)

    async def put(self, request, identifier: UUID):
        if not settings.VUI_AUTH_ENABLED:
            raise WorkspaceMissingError
        actor = request_actor(request)
        try:
            payload = parse_body(self, WorkspaceAccessInput)
            result = await _repository(self, request).replace_access(
                identifier, payload.revision, payload.grants
            )
        except Exception:
            logger.info(
                "access audit subject=%s object=%s action=workspace.share result=denied",
                actor.user_id if actor else "anonymous",
                identifier,
            )
            raise
        logger.info(
            "access audit subject=%s object=%s action=workspace.share result=allowed",
            actor.user_id if actor else "anonymous",
            identifier,
        )
        return response_payload(result)


@a_rest_allowed_http_methods(["GET"])
class WorkspaceRecipientsView(RestView):
    """Find known users and groups for an authorized workspace sharer."""

    async def get(self, request, identifier: UUID):
        if not settings.VUI_AUTH_ENABLED:
            raise WorkspaceMissingError
        query = request.GET.get("q", "").strip()
        if len(query) > 128:
            raise InvalidBodyStructureError
        rows = await _repository(self, request).recipients(identifier, query)
        return response_payload(WorkspaceRecipientsOutput(recipients=rows))
