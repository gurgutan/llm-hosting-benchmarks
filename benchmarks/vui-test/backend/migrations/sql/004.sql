ALTER TABLE vui_workspaces
    ADD COLUMN IF NOT EXISTS owner_id UUID REFERENCES vui_auth_users (id) ON DELETE RESTRICT;

DROP INDEX IF EXISTS uq_vui_workspaces_title_ci;

CREATE UNIQUE INDEX IF NOT EXISTS uq_vui_workspaces_legacy_title_ci
    ON vui_workspaces ((lower(btrim(workspace ->> 'title'))))
    WHERE owner_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_vui_workspaces_owner_title_ci
    ON vui_workspaces (owner_id, (lower(btrim(workspace ->> 'title'))))
    WHERE owner_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS vui_workspace_user_grants
(
    workspace_id UUID NOT NULL REFERENCES vui_workspaces (id) ON DELETE CASCADE,
    user_id      UUID NOT NULL REFERENCES vui_auth_users (id) ON DELETE CASCADE,
    level        VARCHAR(8) NOT NULL,
    PRIMARY KEY (workspace_id, user_id),
    CONSTRAINT ck_workspace_user_grant_level CHECK (level IN ('read', 'edit'))
);

CREATE TABLE IF NOT EXISTS vui_workspace_group_grants
(
    workspace_id UUID NOT NULL REFERENCES vui_workspaces (id) ON DELETE CASCADE,
    group_id     UUID NOT NULL REFERENCES vui_auth_groups (id) ON DELETE CASCADE,
    level        VARCHAR(8) NOT NULL,
    PRIMARY KEY (workspace_id, group_id),
    CONSTRAINT ck_workspace_group_grant_level CHECK (level IN ('read', 'edit'))
);

CREATE INDEX IF NOT EXISTS ix_workspace_user_grants_user_id
    ON vui_workspace_user_grants (user_id);
CREATE INDEX IF NOT EXISTS ix_workspace_group_grants_group_id
    ON vui_workspace_group_grants (group_id);
