CREATE TABLE IF NOT EXISTS vui_workspaces
(
    id         UUID
        PRIMARY KEY,
    revision   INTEGER     NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    workspace  JSONB       NOT NULL,
    CONSTRAINT ck_workspace_revision
        CHECK (revision > 0)
);
