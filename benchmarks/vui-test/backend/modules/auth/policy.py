"""Declare the supported permissions and authorization rules."""

from dataclasses import dataclass
from enum import StrEnum
from types import MappingProxyType
from uuid import UUID


class Permission(StrEnum):
    """Identify a functional permission supported by the application."""

    SEARCH_READ = "search.read"
    SEARCH_EXPORT = "search.export"
    WORKSPACE_READ = "workspace.read"
    WORKSPACE_CREATE = "workspace.create"
    WORKSPACE_UPDATE = "workspace.update"
    WORKSPACE_DELETE = "workspace.delete"
    WORKSPACE_SHARE = "workspace.share"
    WORKSPACE_ADMIN = "workspace.admin"
    SOURCE_ALL = "source.all"
    SOURCE_MANAGE = "source.manage"
    SOURCE_GRANT = "source.grant"
    USER_MANAGE = "user.manage"
    GROUP_MANAGE = "group.manage"
    ROLE_MANAGE = "role.manage"
    ASSIGNMENT_MANAGE = "assignment.manage"
    SETTINGS_MANAGE = "settings.manage"


ADMIN_ROLE_ID = UUID("00000000-0000-0000-0000-000000000001")
OPERATOR_ROLE_ID = UUID("00000000-0000-0000-0000-000000000002")


def builtin_permissions(builtin: str | None) -> frozenset[Permission]:
    """Return the fixed permissions of a built-in role, or none if unknown."""
    if builtin == "administrator":
        return frozenset(Permission)
    if builtin == "operator":
        return frozenset(
            {
                Permission.SEARCH_READ,
                Permission.SEARCH_EXPORT,
                Permission.WORKSPACE_READ,
                Permission.WORKSPACE_CREATE,
                Permission.WORKSPACE_UPDATE,
                Permission.WORKSPACE_DELETE,
                Permission.WORKSPACE_SHARE,
            }
        )
    return frozenset()


class Action(StrEnum):
    """Identify an operation for which authorization is required."""

    SEARCH_CATALOG = "search.catalog"
    SEARCH_READ = "search.read"
    SEARCH_EXPORT = "search.export"
    WORKSPACE_READ = "workspace.read"
    WORKSPACE_CREATE = "workspace.create"
    WORKSPACE_UPDATE = "workspace.update"
    WORKSPACE_DELETE = "workspace.delete"
    WORKSPACE_SHARE = "workspace.share"
    SOURCE_MANAGE = "source.manage"
    SOURCE_GRANT = "source.grant"
    USER_MANAGE = "user.manage"
    GROUP_MANAGE = "group.manage"
    ROLE_MANAGE = "role.manage"
    ASSIGNMENT_MANAGE = "assignment.manage"
    SETTINGS_MANAGE = "settings.manage"


class ObjectScope(StrEnum):
    """Identify the object-level condition required by an action."""

    NONE = "none"
    SOURCE = "source"
    WORKSPACE_READ = "workspace.read"
    WORKSPACE_EDIT = "workspace.edit"
    WORKSPACE_OWNER = "workspace.owner"


@dataclass(frozen=True, slots=True)
class Rule:
    """Bind required functional permissions to an object-level condition."""

    permissions: frozenset[Permission]
    scope: ObjectScope


RULES = MappingProxyType(
    {
        Action.SEARCH_CATALOG: Rule(
            frozenset({Permission.SEARCH_READ}), ObjectScope.NONE
        ),
        Action.SEARCH_READ: Rule(
            frozenset({Permission.SEARCH_READ}), ObjectScope.SOURCE
        ),
        Action.SEARCH_EXPORT: Rule(
            frozenset({Permission.SEARCH_EXPORT}), ObjectScope.SOURCE
        ),
        Action.WORKSPACE_READ: Rule(
            frozenset({Permission.WORKSPACE_READ}), ObjectScope.WORKSPACE_READ
        ),
        Action.WORKSPACE_CREATE: Rule(
            frozenset({Permission.WORKSPACE_CREATE}), ObjectScope.NONE
        ),
        Action.WORKSPACE_UPDATE: Rule(
            frozenset({Permission.WORKSPACE_UPDATE}), ObjectScope.WORKSPACE_EDIT
        ),
        Action.WORKSPACE_DELETE: Rule(
            frozenset({Permission.WORKSPACE_DELETE}), ObjectScope.WORKSPACE_OWNER
        ),
        Action.WORKSPACE_SHARE: Rule(
            frozenset({Permission.WORKSPACE_SHARE}), ObjectScope.WORKSPACE_OWNER
        ),
        Action.SOURCE_MANAGE: Rule(
            frozenset({Permission.SOURCE_MANAGE}), ObjectScope.NONE
        ),
        Action.SOURCE_GRANT: Rule(
            frozenset({Permission.SOURCE_GRANT}), ObjectScope.NONE
        ),
        Action.USER_MANAGE: Rule(frozenset({Permission.USER_MANAGE}), ObjectScope.NONE),
        Action.GROUP_MANAGE: Rule(
            frozenset({Permission.GROUP_MANAGE}), ObjectScope.NONE
        ),
        Action.ROLE_MANAGE: Rule(frozenset({Permission.ROLE_MANAGE}), ObjectScope.NONE),
        Action.ASSIGNMENT_MANAGE: Rule(
            frozenset({Permission.ASSIGNMENT_MANAGE}), ObjectScope.NONE
        ),
        Action.SETTINGS_MANAGE: Rule(
            frozenset({Permission.SETTINGS_MANAGE}), ObjectScope.NONE
        ),
    }
)


def has_permission(action: Action, permissions: frozenset[Permission]) -> bool:
    """Check the registered functional permissions for an action."""
    rule = RULES.get(action)
    return rule is not None and rule.permissions <= permissions
