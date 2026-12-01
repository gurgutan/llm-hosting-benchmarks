"""Administrative catalog and atomic mutations for application RBAC."""

import logging
from asyncio import to_thread
from datetime import UTC, datetime
from typing import cast
from uuid import UUID, uuid4

from django.contrib.auth.hashers import make_password
from django.http import HttpRequest, JsonResponse
from lamb.exc import InvalidBodyStructureError
from lamb.rest.decorators import a_rest_allowed_http_methods
from lamb.rest.rest_view import RestView
from pydantic import ValidationError
from sqlalchemy import delete, exists, func, or_, select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from modules.auth import admin_schemas as schemas
from modules.auth.http import auth_error, auth_json
from modules.auth.middleware import request_actor
from modules.auth.models import (
    AuthGroup,
    AuthGroupRole,
    AuthMembership,
    AuthRole,
    AuthRolePermission,
    AuthSession,
    AuthUser,
    AuthUserRole,
)
from modules.auth.policy import (
    ADMIN_ROLE_ID,
    Action,
    Permission,
    builtin_permissions,
    has_permission,
)
from modules.auth.sessions import Actor, effective_permissions, identity_key

logger = logging.getLogger(__name__)
ACCESS_LOCK_ID = 0x5655490000000001

_ACTIONS = {
    ("user", "create"): Action.USER_MANAGE,
    ("user", "update"): Action.USER_MANAGE,
    ("user", "reset_password"): Action.USER_MANAGE,
    ("group", "create"): Action.GROUP_MANAGE,
    ("group", "update"): Action.GROUP_MANAGE,
    ("group", "delete"): Action.GROUP_MANAGE,
    ("group", "set_members"): Action.GROUP_MANAGE,
    ("role", "create"): Action.ROLE_MANAGE,
    ("role", "update"): Action.ROLE_MANAGE,
    ("role", "delete"): Action.ROLE_MANAGE,
    ("user", "set_roles"): Action.ASSIGNMENT_MANAGE,
    ("group", "set_roles"): Action.ASSIGNMENT_MANAGE,
}
_PAYLOADS: dict[tuple[str, str], type[schemas.Input]] = {
    ("user", "create"): schemas.UserCreate,
    ("user", "update"): schemas.UserUpdate,
    ("user", "reset_password"): schemas.PasswordReset,
    ("group", "create"): schemas.GroupWrite,
    ("group", "update"): schemas.GroupWrite,
    ("group", "delete"): schemas.Empty,
    ("group", "set_members"): schemas.MembersWrite,
    ("role", "create"): schemas.RoleWrite,
    ("role", "update"): schemas.RoleWrite,
    ("role", "delete"): schemas.Empty,
    ("user", "set_roles"): schemas.RolesWrite,
    ("group", "set_roles"): schemas.RolesWrite,
}


class AccessError(Exception):
    """Carry a safe, stable error for an administrative operation."""

    def __init__(self, status: int, code: str, message: str) -> None:
        self.status = status
        self.code = code
        self.message = message
        super().__init__(code)


def _input_error() -> AccessError:
    return AccessError(400, "ACCESS_INPUT", "Некорректные данные доступа")


def _forbidden() -> AccessError:
    return AccessError(403, "AUTH_FORBIDDEN", "Действие недоступно")


def _session_error() -> AccessError:
    return AccessError(401, "AUTH_SESSION", "Сеанс недействителен")


def _conflict(code: str) -> AccessError:
    return AccessError(409, code, "Изменение доступа отклонено")


def _uuid(value: str) -> UUID:
    try:
        return UUID(value)
    except ValueError, AttributeError:
        raise _input_error() from None


def _ids(values: list[str]) -> set[UUID]:
    result = {_uuid(value) for value in values}
    if len(result) != len(values):
        raise _input_error()
    return result


def _text(value: str, *, empty: bool = False) -> str:
    result = value.strip()
    try:
        result.encode("utf-8")
    except UnicodeError:
        raise _input_error() from None
    if "\x00" in result or (not result and not empty):
        raise _input_error()
    return result


def _name(value: str) -> tuple[str, str]:
    name = _text(value)
    key = identity_key(name)
    if not key or len(key) > 256 or "\x00" in key:
        raise _input_error()
    return name, key


def _password(value: str) -> str:
    try:
        value.encode("utf-8")
    except UnicodeError:
        raise _input_error() from None
    if "\x00" in value:
        raise _input_error()
    return value


def _role_permissions(values: list[str]) -> set[Permission]:
    try:
        result = {Permission(value) for value in values}
    except ValueError:
        raise _input_error() from None
    if len(result) != len(values):
        raise _input_error()
    return result


def _parse_payload(command: schemas.Command) -> schemas.Input:
    model = _PAYLOADS.get((command.entity, command.operation))
    if model is None:
        raise _input_error()
    try:
        return model.model_validate(command.payload)
    except ValidationError:
        raise _input_error() from None


async def _live_permissions(db: AsyncSession, actor: Actor) -> frozenset[Permission]:
    now = datetime.now(UTC)
    user_id = await db.scalar(
        select(AuthUser.id)
        .join(AuthSession, AuthSession.user_id == AuthUser.id)
        .where(
            AuthUser.id == actor.user_id,
            AuthUser.is_active,
            AuthUser.provider == "local",
            AuthSession.id == actor.session_id,
            AuthSession.access_expires_at > now,
            AuthSession.expires_at > now,
        )
    )
    if user_id is None:
        raise _session_error()
    return await effective_permissions(db, user_id)


async def _last_administrator(db: AsyncSession) -> None:
    direct = exists(
        select(AuthUserRole.user_id).where(
            AuthUserRole.user_id == AuthUser.id,
            AuthUserRole.role_id == ADMIN_ROLE_ID,
        )
    )
    via_group = exists(
        select(AuthMembership.user_id)
        .join(AuthGroup, AuthGroup.id == AuthMembership.group_id)
        .join(AuthGroupRole, AuthGroupRole.group_id == AuthGroup.id)
        .where(
            AuthMembership.user_id == AuthUser.id,
            AuthGroup.provider == "local",
            AuthGroupRole.role_id == ADMIN_ROLE_ID,
        )
    )
    active = await db.scalar(
        select(AuthUser.id)
        .where(AuthUser.provider == "local", AuthUser.is_active, or_(direct, via_group))
        .limit(1)
    )
    if active is None:
        raise _conflict("ACCESS_LAST_ADMIN")


async def _target[T: AuthUser | AuthGroup | AuthRole](
    db: AsyncSession, model: type[T], command: schemas.Command
) -> T:
    assert command.id is not None and command.revision is not None
    entity = await db.get(model, _uuid(command.id), populate_existing=True)
    if entity is None:
        raise AccessError(404, "ACCESS_NOT_FOUND", "Объект доступа не найден")
    if entity.revision != command.revision:
        raise _conflict("ACCESS_REVISION")
    return entity


async def _ensure_ids[T: AuthUser | AuthRole](
    db: AsyncSession, model: type[T], identifiers: set[UUID]
) -> None:
    if not identifiers:
        return
    found = set(
        (await db.scalars(select(model.id).where(model.id.in_(identifiers)))).all()
    )
    if found != identifiers:
        raise AccessError(404, "ACCESS_NOT_FOUND", "Объект доступа не найден")


async def _set_members(db: AsyncSession, group: AuthGroup, values: list[str]) -> None:
    identifiers = _ids(values)
    await _ensure_ids(db, AuthUser, identifiers)
    await db.execute(delete(AuthMembership).where(AuthMembership.group_id == group.id))
    db.add_all(
        AuthMembership(user_id=user_id, group_id=group.id) for user_id in identifiers
    )


async def _set_roles(
    db: AsyncSession, target: AuthUser | AuthGroup, values: list[str]
) -> None:
    identifiers = _ids(values)
    await _ensure_ids(db, AuthRole, identifiers)
    if isinstance(target, AuthUser):
        await db.execute(delete(AuthUserRole).where(AuthUserRole.user_id == target.id))
        db.add_all(
            AuthUserRole(user_id=target.id, role_id=role_id) for role_id in identifiers
        )
    else:
        await db.execute(
            delete(AuthGroupRole).where(AuthGroupRole.group_id == target.id)
        )
        db.add_all(
            AuthGroupRole(group_id=target.id, role_id=role_id)
            for role_id in identifiers
        )


async def _set_role_content(
    db: AsyncSession, role: AuthRole, data: schemas.RoleWrite
) -> None:
    permissions = _role_permissions(data.permissions)
    role.name, role.name_key = _name(data.name)
    role.description = _text(data.description, empty=True)
    await db.execute(
        delete(AuthRolePermission).where(AuthRolePermission.role_id == role.id)
    )
    db.add_all(
        AuthRolePermission(role_id=role.id, permission=permission)
        for permission in permissions
    )


async def _mutate_user(
    db: AsyncSession,
    command: schemas.Command,
    data: schemas.Input,
    password_hash: str | None,
) -> tuple[UUID, int | None]:
    if isinstance(data, schemas.UserCreate):
        assert password_hash is not None
        login, key = _name(data.login)
        user = AuthUser(
            id=uuid4(),
            login=login,
            login_key=key,
            display_name=_text(data.display_name),
            provider="local",
            password_hash=password_hash,
            is_active=True,
            revision=1,
        )
        db.add(user)
        return user.id, user.revision
    user = await _target(db, AuthUser, command)
    if isinstance(data, schemas.RolesWrite):
        await _set_roles(db, user, data.role_ids)
    else:
        if user.provider != "local":
            raise _conflict("ACCESS_CONFLICT")
        if isinstance(data, schemas.UserUpdate):
            if data.display_name is not None:
                user.display_name = _text(data.display_name)
            if data.is_active is not None:
                user.is_active = data.is_active
                if not user.is_active:
                    await db.execute(
                        delete(AuthSession).where(AuthSession.user_id == user.id)
                    )
        elif isinstance(data, schemas.PasswordReset):
            assert password_hash is not None
            user.password_hash = password_hash
            await db.execute(delete(AuthSession).where(AuthSession.user_id == user.id))
        else:
            raise _input_error()
    user.revision += 1
    return user.id, user.revision


async def _mutate_group(
    db: AsyncSession, command: schemas.Command, data: schemas.Input
) -> tuple[UUID, int | None]:
    if command.operation == "create":
        assert isinstance(data, schemas.GroupWrite)
        name, key = _name(data.name)
        group = AuthGroup(
            id=uuid4(), name=name, name_key=key, provider="local", revision=1
        )
        db.add(group)
        return group.id, group.revision
    group = await _target(db, AuthGroup, command)
    if isinstance(data, schemas.RolesWrite):
        await _set_roles(db, group, data.role_ids)
    else:
        if group.provider != "local":
            raise _conflict("ACCESS_CONFLICT")
        if isinstance(data, schemas.GroupWrite):
            group.name, group.name_key = _name(data.name)
        elif isinstance(data, schemas.MembersWrite):
            await _set_members(db, group, data.user_ids)
        elif isinstance(data, schemas.Empty):
            await db.delete(group)
            return group.id, None
        else:
            raise _input_error()
    group.revision += 1
    return group.id, group.revision


async def _mutate_role(
    db: AsyncSession, command: schemas.Command, data: schemas.Input
) -> tuple[UUID, int | None]:
    if command.operation == "create":
        assert isinstance(data, schemas.RoleWrite)
        name, key = _name(data.name)
        role = AuthRole(id=uuid4(), name=name, name_key=key, description="", revision=1)
        db.add(role)
        await db.flush()
        await _set_role_content(db, role, data)
        return role.id, role.revision
    role = await _target(db, AuthRole, command)
    if role.builtin is not None:
        raise _conflict("ACCESS_BUILTIN")
    if isinstance(data, schemas.RoleWrite):
        await _set_role_content(db, role, data)
        role.revision += 1
        return role.id, role.revision
    if isinstance(data, schemas.Empty):
        used = await db.scalar(
            select(
                or_(
                    exists(
                        select(AuthUserRole.user_id).where(
                            AuthUserRole.role_id == role.id
                        )
                    ),
                    exists(
                        select(AuthGroupRole.group_id).where(
                            AuthGroupRole.role_id == role.id
                        )
                    ),
                )
            )
        )
        if used:
            raise _conflict("ACCESS_ASSIGNED")
        await db.delete(role)
        return role.id, None
    raise _input_error()


def _audit(
    actor: Actor, command: schemas.Command, target: UUID | None, result: str
) -> None:
    logger.info(
        "access audit action=%s.%s result=%s subject=%s object=%s",
        command.entity,
        command.operation,
        result,
        actor.user_id,
        target or "unknown",
    )


async def mutate(
    db: AsyncSession, actor: Actor, command: schemas.Command
) -> dict[str, object]:
    """Apply one authorized RBAC change under the shared administrator lock."""
    target = None
    try:
        target = _uuid(command.id) if command.id is not None else None
        data = _parse_payload(command)
        action = _ACTIONS[(command.entity, command.operation)]
        if not has_permission(action, actor.permissions):
            raise _forbidden()
        password_hash = None
        if isinstance(data, (schemas.UserCreate, schemas.PasswordReset)):
            password_hash = await to_thread(make_password, _password(data.password))
        await db.execute(select(func.pg_advisory_xact_lock(ACCESS_LOCK_ID)))
        if not has_permission(action, await _live_permissions(db, actor)):
            raise _forbidden()
        if command.entity == "user":
            target, revision = await _mutate_user(db, command, data, password_hash)
        elif command.entity == "group":
            target, revision = await _mutate_group(db, command, data)
        else:
            target, revision = await _mutate_role(db, command, data)
        await db.flush()
        await _last_administrator(db)
        await db.commit()
    except IntegrityError:
        await db.rollback()
        _audit(actor, command, target, "denied")
        raise _conflict("ACCESS_CONFLICT") from None
    except AccessError, SQLAlchemyError:
        await db.rollback()
        _audit(actor, command, target, "denied")
        raise
    _audit(actor, command, target, "allowed")
    return {"id": str(target), "revision": revision}


async def _snapshot(
    db: AsyncSession, permissions: frozenset[Permission]
) -> dict[str, object]:
    can_users = has_permission(Action.USER_MANAGE, permissions)
    can_groups = has_permission(Action.GROUP_MANAGE, permissions)
    can_roles = has_permission(Action.ROLE_MANAGE, permissions)
    can_assign = has_permission(Action.ASSIGNMENT_MANAGE, permissions)
    if not (can_users or can_groups or can_roles or can_assign):
        raise _forbidden()

    users = (
        (
            await db.scalars(
                select(AuthUser)
                .order_by(AuthUser.login_key, AuthUser.id)
                .execution_options(populate_existing=True)
            )
        ).all()
        if can_users or can_groups or can_assign
        else []
    )
    groups = (
        (
            await db.scalars(
                select(AuthGroup)
                .order_by(AuthGroup.name_key, AuthGroup.id)
                .execution_options(populate_existing=True)
            )
        ).all()
        if can_groups or can_assign
        else []
    )
    roles = (
        (
            await db.scalars(
                select(AuthRole)
                .order_by(AuthRole.name_key, AuthRole.id)
                .execution_options(populate_existing=True)
            )
        ).all()
        if can_roles or can_assign
        else []
    )
    memberships: dict[UUID, set[UUID]] = {user.id: set() for user in users}
    members: dict[UUID, set[UUID]] = {group.id: set() for group in groups}
    if can_groups or can_assign:
        for user_id, group_id in await db.execute(
            select(AuthMembership.user_id, AuthMembership.group_id)
        ):
            memberships[user_id].add(group_id)
            members[group_id].add(user_id)

    role_permissions: dict[UUID, set[Permission]] = {
        role.id: set(builtin_permissions(role.builtin)) for role in roles
    }
    if can_roles or can_assign:
        for role_id, permission in await db.execute(
            select(AuthRolePermission.role_id, AuthRolePermission.permission)
            .join(AuthRole, AuthRole.id == AuthRolePermission.role_id)
            .where(AuthRole.builtin.is_(None))
        ):
            if permission in Permission:
                role_permissions[role_id].add(Permission(permission))

    direct_roles: dict[UUID, set[UUID]] = {user.id: set() for user in users}
    group_roles: dict[UUID, set[UUID]] = {group.id: set() for group in groups}
    if can_assign:
        for user_id, role_id in await db.execute(
            select(AuthUserRole.user_id, AuthUserRole.role_id)
        ):
            direct_roles[user_id].add(role_id)
        for group_id, role_id in await db.execute(
            select(AuthGroupRole.group_id, AuthGroupRole.role_id)
        ):
            group_roles[group_id].add(role_id)

    user_rows: list[dict[str, object]] = []
    for user in users:
        row: dict[str, object] = {
            "id": str(user.id),
            "login": user.login,
            "display_name": user.display_name,
            "provider": user.provider,
            "is_active": user.is_active,
            "revision": user.revision,
        }
        if can_groups or can_assign:
            row["group_ids"] = sorted(str(item) for item in memberships[user.id])
        if can_assign:
            row["direct_role_ids"] = sorted(str(item) for item in direct_roles[user.id])
            sources: dict[Permission, list[dict[str, str | None]]] = {}
            grants = []
            if user.is_active:
                grants = [(role_id, None) for role_id in direct_roles[user.id]]
                grants += [
                    (role_id, group_id)
                    for group_id in memberships[user.id]
                    for role_id in group_roles[group_id]
                ]
            for role_id, group_id in sorted(
                grants, key=lambda item: (str(item[0]), str(item[1] or ""))
            ):
                for permission in role_permissions[role_id]:
                    sources.setdefault(permission, []).append(
                        {
                            "role_id": str(role_id),
                            "group_id": str(group_id) if group_id else None,
                        }
                    )
            row["effective_permissions"] = [
                {"permission": permission, "sources": sources[permission]}
                for permission in sorted(sources)
            ]
        user_rows.append(row)

    group_rows: list[dict[str, object]] = []
    for group in groups:
        row = {
            "id": str(group.id),
            "name": group.name,
            "provider": group.provider,
            "revision": group.revision,
            "member_ids": sorted(str(item) for item in members[group.id]),
        }
        if can_assign:
            row["role_ids"] = sorted(str(item) for item in group_roles[group.id])
        group_rows.append(row)
    role_rows = [
        {
            "id": str(role.id),
            "name": role.name,
            "description": role.description,
            "builtin": role.builtin,
            "revision": role.revision,
            "permissions": sorted(role_permissions[role.id]),
        }
        for role in roles
    ]
    return {
        "users": user_rows,
        "groups": group_rows,
        "roles": role_rows,
        "permissions": sorted(Permission) if can_roles or can_assign else [],
    }


async def snapshot(db: AsyncSession, actor: Actor) -> dict[str, object]:
    """Read a consistent, permission-filtered administrative catalog."""
    try:
        await db.execute(select(func.pg_advisory_xact_lock_shared(ACCESS_LOCK_ID)))
        permissions = await _live_permissions(db, actor)
        return await _snapshot(db, permissions)
    finally:
        await db.rollback()


@a_rest_allowed_http_methods(["GET", "POST"])
class AdminAccessView(RestView):
    """Expose the RBAC catalog and apply individually authorized changes."""

    @property
    def session_db(self) -> AsyncSession:
        """Return the request-scoped primary database session."""
        return cast(AsyncSession, self.db_session)

    async def get(self, request: HttpRequest) -> JsonResponse:
        """Return only the catalogs needed by the actor's administrative actions."""
        actor = request_actor(request)
        if actor is None:
            return auth_error(401, "AUTH_SESSION", "Сеанс недействителен")
        try:
            return auth_json(await snapshot(self.session_db, actor))
        except AccessError as error:
            return auth_error(error.status, error.code, error.message)
        except SQLAlchemyError:
            return auth_error(503, "AUTH_UNAVAILABLE", "Хранилище доступа недоступно")

    async def post(self, request: HttpRequest) -> JsonResponse:
        """Validate and apply one command without returning submitted secrets."""
        actor = request_actor(request)
        if actor is None:
            return auth_error(401, "AUTH_SESSION", "Сеанс недействителен")
        try:
            command = schemas.Command.model_validate(self.parsed_body)
        except ValidationError, InvalidBodyStructureError, ValueError:
            logger.info(
                "access audit action=invalid result=denied subject=%s object=unknown",
                actor.user_id,
            )
            error = _input_error()
            return auth_error(error.status, error.code, error.message)
        try:
            return auth_json(await mutate(self.session_db, actor, command))
        except AccessError as error:
            return auth_error(error.status, error.code, error.message)
        except SQLAlchemyError:
            return auth_error(503, "AUTH_UNAVAILABLE", "Хранилище доступа недоступно")
