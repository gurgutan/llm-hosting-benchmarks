"""Manage versioned source settings and explicit source grants."""

import logging
from typing import cast
from uuid import UUID, uuid4

from django.http import HttpRequest, JsonResponse
from lamb.exc import InvalidBodyStructureError
from lamb.rest.decorators import a_rest_allowed_http_methods
from lamb.rest.rest_view import RestView
from pydantic import ValidationError
from sqlalchemy import delete, select, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from modules.auth.http import allowed_write, auth_error, auth_json
from modules.auth.middleware import request_actor
from modules.auth.models import AuthGroup, AuthUser
from modules.auth.policy import Action, has_permission
from modules.auth.sessions import ACCESS_COOKIE, Actor, actor_from_access
from modules.core.models import SavedWorkspace
from modules.search.source_config import (
    SourceConfigurationError,
    decrypt_secret,
    encrypt_secret,
)
from modules.search.source_models import (
    SOURCE_MUTATION_LOCK,
    SearchSettings,
    SearchSource,
    SourceGroupGrant,
    SourceUserGrant,
)
from modules.search.source_schemas import (
    AdminMutation,
    SearchLimits,
    SourceCreate,
    SourceGrants,
    SourceUpdate,
)

logger = logging.getLogger(__name__)


class AdminFailure(Exception):
    """Represent a safe, public failure of an administrative operation."""

    def __init__(self, status: int, code: str, message: str) -> None:
        self.status, self.code, self.message = status, code, message
        super().__init__(code)


def _can(actor: Actor, action: Action) -> bool:
    return has_permission(action, actor.permissions)


def _require_actor(request: HttpRequest) -> Actor:
    actor = request_actor(request)
    if actor is None:
        raise AdminFailure(401, "AUTH_SESSION", "Сеанс недействителен")
    return actor


def _audit(
    actor: Actor | None, action: str, identifier: str | None, result: str
) -> None:
    logger.info(
        "access audit subject=%s object=%s action=%s result=%s",
        actor.user_id if actor else "anonymous",
        identifier or "search-settings",
        action,
        result,
    )


async def _locked_settings(db: AsyncSession) -> SearchSettings:
    await db.execute(
        text("SELECT pg_advisory_xact_lock(:key)"), {"key": SOURCE_MUTATION_LOCK}
    )
    state = await db.scalar(
        select(SearchSettings).where(SearchSettings.id == 1).with_for_update()
    )
    if state is None or not state.activated:
        raise AdminFailure(409, "SOURCE_NOT_ACTIVE", "Настройки поиска не активированы")
    return state


async def _source_for_update(db: AsyncSession, mutation: AdminMutation) -> SearchSource:
    if mutation.id is None or mutation.revision is None:
        raise AdminFailure(400, "SOURCE_INPUT", "Некорректные данные настройки")
    source = await db.scalar(
        select(SearchSource)
        .where(SearchSource.id == mutation.id, SearchSource.deleted.is_(False))
        .with_for_update()
    )
    if source is None:
        raise AdminFailure(404, "SOURCE_NOT_FOUND", "Источник не найден")
    if source.revision != mutation.revision:
        raise AdminFailure(409, "SOURCE_REVISION", "Настройка уже изменена")
    return source


async def _recipients(db: AsyncSession) -> dict[str, list[dict[str, str]]]:
    users = (
        await db.execute(
            select(AuthUser.id, AuthUser.display_name, AuthUser.provider).order_by(
                AuthUser.display_name, AuthUser.id
            )
        )
    ).all()
    groups = (
        await db.execute(
            select(AuthGroup.id, AuthGroup.name, AuthGroup.provider).order_by(
                AuthGroup.name, AuthGroup.id
            )
        )
    ).all()
    return {
        "users": [
            {"id": str(identifier), "display_name": name, "provider": provider}
            for identifier, name, provider in users
        ],
        "groups": [
            {"id": str(identifier), "name": name, "provider": provider}
            for identifier, name, provider in groups
        ],
    }


async def admin_snapshot(db: AsyncSession, actor: Actor) -> dict[str, object]:
    """Return only sections authorized for the actor, without stored credentials."""
    can_manage = _can(actor, Action.SOURCE_MANAGE)
    can_grant = _can(actor, Action.SOURCE_GRANT)
    can_settings = _can(actor, Action.SETTINGS_MANAGE)
    if not (can_manage or can_grant or can_settings):
        raise AdminFailure(403, "AUTH_FORBIDDEN", "Действие недоступно")
    state = await db.get(SearchSettings, 1)
    if state is None or not state.activated:
        raise AdminFailure(409, "SOURCE_NOT_ACTIVE", "Настройки поиска не активированы")
    sources: list[dict[str, object]] = []
    if can_manage or can_grant:
        rows = (
            await db.scalars(
                select(SearchSource)
                .where(SearchSource.deleted.is_(False))
                .order_by(SearchSource.position)
            )
        ).all()
        users: dict[str, list[str]] = {}
        groups: dict[str, list[str]] = {}
        if can_grant:
            for source_id, user_id in await db.execute(
                select(SourceUserGrant.source_id, SourceUserGrant.user_id)
            ):
                users.setdefault(source_id, []).append(str(user_id))
            for source_id, group_id in await db.execute(
                select(SourceGroupGrant.source_id, SourceGroupGrant.group_id)
            ):
                groups.setdefault(source_id, []).append(str(group_id))
        for source in rows:
            item: dict[str, object] = {
                "id": source.id,
                "revision": source.revision,
                "name": source.name,
            }
            if can_manage:
                item.update(
                    {
                        "base_url": source.base_url,
                        "auth_kind": source.auth_kind,
                        "account_id": source.account_id,
                        "project_id": source.project_id,
                        "has_login": source.login_secret is not None,
                        "has_password": source.password_secret is not None,
                    }
                )
            if can_grant:
                item.update(
                    {
                        "user_ids": sorted(users.get(source.id, [])),
                        "group_ids": sorted(groups.get(source.id, [])),
                    }
                )
            sources.append(item)
    return {
        "sources": sources,
        "settings": {
            "revision": state.revision,
            "values": state.limits,
            "apply": "immediate",
        }
        if can_settings
        else None,
        "recipients": await _recipients(db) if can_grant else None,
    }


def _new_source(payload: SourceCreate) -> SearchSource:
    return SearchSource(
        id=uuid4().hex,
        revision=1,
        name=payload.name,
        base_url=payload.base_url,
        auth_kind=payload.auth_kind,
        login_secret=encrypt_secret(payload.login),
        password_secret=encrypt_secret(payload.password),
        account_id=payload.account_id,
        project_id=payload.project_id,
        deleted=False,
    )


def _update_source(source: SearchSource, payload: SourceUpdate) -> None:
    old_login = decrypt_secret(source.login_secret)
    old_password = decrypt_secret(source.password_secret)
    kind = payload.auth_kind or source.auth_kind
    if kind == "basic" and (
        not (payload.login or old_login) or not (payload.password or old_password)
    ):
        raise AdminFailure(400, "SOURCE_INPUT", "Для Basic нужны логин и пароль")
    if payload.name is not None:
        source.name = payload.name
    source.auth_kind = kind
    if payload.login is not None:
        source.login_secret = encrypt_secret(payload.login)
    if payload.password is not None:
        source.password_secret = encrypt_secret(payload.password)


async def _set_grants(
    db: AsyncSession, source: SearchSource, payload: SourceGrants
) -> None:
    users = {UUID(item) for item in payload.user_ids}
    groups = {UUID(item) for item in payload.group_ids}
    found_users = set(
        (await db.scalars(select(AuthUser.id).where(AuthUser.id.in_(users)))).all()
    )
    found_groups = set(
        (await db.scalars(select(AuthGroup.id).where(AuthGroup.id.in_(groups)))).all()
    )
    if users != found_users or groups != found_groups:
        raise AdminFailure(400, "SOURCE_RECIPIENT", "Получатель доступа не найден")
    await db.execute(
        delete(SourceUserGrant).where(SourceUserGrant.source_id == source.id)
    )
    await db.execute(
        delete(SourceGroupGrant).where(SourceGroupGrant.source_id == source.id)
    )
    db.add_all(
        [SourceUserGrant(source_id=source.id, user_id=user_id) for user_id in users]
    )
    db.add_all(
        [
            SourceGroupGrant(source_id=source.id, group_id=group_id)
            for group_id in groups
        ]
    )


async def _delete_source(db: AsyncSession, source: SearchSource) -> None:
    used = await db.scalar(
        select(SavedWorkspace.id)
        .where(SavedWorkspace.workspace["sourceId"].astext == source.id)
        .limit(1)
    )
    if used is not None:
        raise AdminFailure(
            409, "SOURCE_IN_USE", "Источник используется сохранённым workspace"
        )
    decrypt_secret(source.login_secret)
    decrypt_secret(source.password_secret)
    source.deleted = True
    source.login_secret = None
    source.password_secret = None
    await db.execute(
        delete(SourceUserGrant).where(SourceUserGrant.source_id == source.id)
    )
    await db.execute(
        delete(SourceGroupGrant).where(SourceGroupGrant.source_id == source.id)
    )


async def mutate(
    db: AsyncSession, actor: Actor, mutation: AdminMutation, access: str | None
) -> dict[str, object]:
    """Commit one validated, optimistic source or search-settings change."""
    action = (
        Action.SETTINGS_MANAGE
        if mutation.entity == "settings"
        else (
            Action.SOURCE_GRANT
            if mutation.operation == "set_grants"
            else Action.SOURCE_MANAGE
        )
    )
    if not _can(actor, action):
        raise AdminFailure(403, "AUTH_FORBIDDEN", "Действие недоступно")
    state = await _locked_settings(db)
    current = await actor_from_access(db, access)
    if current is None or (current.user_id, current.session_id) != (
        actor.user_id,
        actor.session_id,
    ):
        raise AdminFailure(401, "AUTH_SESSION", "Сеанс недействителен")
    if not _can(current, action):
        raise AdminFailure(403, "AUTH_FORBIDDEN", "Действие недоступно")
    if mutation.entity == "settings":
        if (
            mutation.operation != "update"
            or mutation.id is not None
            or mutation.revision is None
        ):
            raise AdminFailure(400, "SOURCE_INPUT", "Некорректные данные настройки")
        if state.revision != mutation.revision:
            raise AdminFailure(409, "SOURCE_REVISION", "Настройка уже изменена")
        state.limits = SearchLimits.model_validate(mutation.payload).model_dump()
        state.revision += 1
        identifier, revision = None, state.revision
    elif mutation.operation == "create":
        if mutation.id is not None or mutation.revision is not None:
            raise AdminFailure(400, "SOURCE_INPUT", "Некорректные данные настройки")
        source = _new_source(SourceCreate.model_validate(mutation.payload))
        db.add(source)
        identifier, revision = source.id, source.revision
    else:
        source = await _source_for_update(db, mutation)
        if mutation.operation == "update":
            _update_source(source, SourceUpdate.model_validate(mutation.payload))
        elif mutation.operation == "set_grants":
            await _set_grants(db, source, SourceGrants.model_validate(mutation.payload))
        elif mutation.operation == "delete" and not mutation.payload:
            await _delete_source(db, source)
        else:
            raise AdminFailure(400, "SOURCE_INPUT", "Некорректные данные настройки")
        source.revision += 1
        identifier, revision = source.id, source.revision
    state.runtime_revision += 1
    await db.commit()
    return {"entity": mutation.entity, "id": identifier, "revision": revision}


@a_rest_allowed_http_methods(["GET", "POST"])
class SourceAdminView(RestView):
    """Provide uncached, permission-separated search administration."""

    @property
    def session_db(self) -> AsyncSession:
        """Return the primary request-scoped database session."""
        return cast(AsyncSession, self.db_session)

    async def dispatch(self, request: HttpRequest, *args, **kwargs):
        """Sanitize database, validation and authorization failures."""
        try:
            if request.method == "POST" and not allowed_write(request):
                raise AdminFailure(403, "AUTH_ORIGIN", "Запрос отклонён")
            return await super().dispatch(request, *args, **kwargs)
        except AdminFailure as error:
            await self.session_db.rollback()
            return auth_error(error.status, error.code, error.message)
        except ValidationError, InvalidBodyStructureError, ValueError:
            await self.session_db.rollback()
            return auth_error(400, "SOURCE_INPUT", "Некорректные данные настройки")
        except SQLAlchemyError, SourceConfigurationError:
            await self.session_db.rollback()
            return auth_error(503, "SOURCE_UNAVAILABLE", "Настройки поиска недоступны")

    async def get(self, request: HttpRequest) -> JsonResponse:
        """Return only the sections available through the actor's permissions."""
        return auth_json(await admin_snapshot(self.session_db, _require_actor(request)))

    async def post(self, request: HttpRequest) -> JsonResponse:
        """Apply one mutation and audit the outcome without recording its payload."""
        actor = _require_actor(request)
        try:
            mutation = AdminMutation.model_validate(self.parsed_body)
        except ValidationError, InvalidBodyStructureError, ValueError:
            _audit(actor, "invalid", None, "denied")
            raise
        try:
            result = await mutate(
                self.session_db, actor, mutation, request.COOKIES.get(ACCESS_COOKIE)
            )
        except Exception:
            _audit(actor, mutation.operation, mutation.id, "denied")
            raise
        _audit(
            actor,
            mutation.operation,
            mutation.id or cast(str | None, result["id"]),
            "allowed",
        )
        return auth_json(result)
