"""Verify the built-in roles and declarative authorization matrix."""

from dataclasses import FrozenInstanceError
from typing import Any, cast
from uuid import UUID

import pytest

from modules.auth.policy import (
    ADMIN_ROLE_ID,
    OPERATOR_ROLE_ID,
    RULES,
    Action,
    ObjectScope,
    Permission,
    Rule,
    builtin_permissions,
)


def test_builtin_roles_have_stable_ids_and_fixed_permissions() -> None:
    """Give the administrator the catalogue and the operator its stated subset."""
    assert ADMIN_ROLE_ID == UUID("00000000-0000-0000-0000-000000000001")
    assert OPERATOR_ROLE_ID == UUID("00000000-0000-0000-0000-000000000002")
    assert builtin_permissions("administrator") == frozenset(Permission)
    assert builtin_permissions("operator") == frozenset(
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
    assert builtin_permissions(None) == frozenset()
    assert builtin_permissions("unknown") == frozenset()


def test_permission_catalogue_has_stable_codes() -> None:
    """Keep persisted role permissions independent of display names."""
    assert {permission.value for permission in Permission} == {
        "search.read",
        "search.export",
        "workspace.read",
        "workspace.create",
        "workspace.update",
        "workspace.delete",
        "workspace.share",
        "workspace.admin",
        "source.all",
        "source.manage",
        "source.grant",
        "user.manage",
        "group.manage",
        "role.manage",
        "assignment.manage",
        "settings.manage",
    }


@pytest.mark.parametrize(
    ("action", "permission", "scope"),
    [
        (Action.SEARCH_CATALOG, Permission.SEARCH_READ, ObjectScope.NONE),
        (Action.SEARCH_READ, Permission.SEARCH_READ, ObjectScope.SOURCE),
        (Action.SEARCH_EXPORT, Permission.SEARCH_EXPORT, ObjectScope.SOURCE),
        (Action.WORKSPACE_READ, Permission.WORKSPACE_READ, ObjectScope.WORKSPACE_READ),
        (Action.WORKSPACE_CREATE, Permission.WORKSPACE_CREATE, ObjectScope.NONE),
        (
            Action.WORKSPACE_UPDATE,
            Permission.WORKSPACE_UPDATE,
            ObjectScope.WORKSPACE_EDIT,
        ),
        (
            Action.WORKSPACE_DELETE,
            Permission.WORKSPACE_DELETE,
            ObjectScope.WORKSPACE_OWNER,
        ),
        (
            Action.WORKSPACE_SHARE,
            Permission.WORKSPACE_SHARE,
            ObjectScope.WORKSPACE_OWNER,
        ),
        (Action.SOURCE_MANAGE, Permission.SOURCE_MANAGE, ObjectScope.NONE),
        (Action.SOURCE_GRANT, Permission.SOURCE_GRANT, ObjectScope.NONE),
        (Action.USER_MANAGE, Permission.USER_MANAGE, ObjectScope.NONE),
        (Action.GROUP_MANAGE, Permission.GROUP_MANAGE, ObjectScope.NONE),
        (Action.ROLE_MANAGE, Permission.ROLE_MANAGE, ObjectScope.NONE),
        (Action.ASSIGNMENT_MANAGE, Permission.ASSIGNMENT_MANAGE, ObjectScope.NONE),
        (Action.SETTINGS_MANAGE, Permission.SETTINGS_MANAGE, ObjectScope.NONE),
    ],
)
def test_actions_require_the_expected_permission_and_scope(
    action: Action, permission: Permission, scope: ObjectScope
) -> None:
    """Keep functional and object access requirements separate for each action."""
    assert RULES[action] == Rule(frozenset({permission}), scope)


def test_registry_is_complete_and_does_not_define_unknown_actions() -> None:
    """Require callers to deny actions missing from the immutable registry."""
    assert set(RULES) == set(Action)
    assert "unknown.action" not in RULES
    with pytest.raises(TypeError):
        cast(Any, RULES)[Action.SEARCH_READ] = Rule(frozenset(), ObjectScope.NONE)
    with pytest.raises(FrozenInstanceError):
        cast(Any, RULES[Action.SEARCH_READ]).scope = ObjectScope.NONE
