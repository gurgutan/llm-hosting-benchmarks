CREATE TABLE IF NOT EXISTS vui_search_settings
(
    id               INTEGER PRIMARY KEY DEFAULT 1,
    activated        BOOLEAN NOT NULL DEFAULT FALSE,
    revision         INTEGER NOT NULL DEFAULT 1,
    runtime_revision BIGINT NOT NULL DEFAULT 0,
    limits           JSONB NOT NULL DEFAULT '{}'::jsonb,
    CONSTRAINT ck_search_settings_singleton CHECK (id = 1),
    CONSTRAINT ck_search_settings_revision CHECK (revision > 0),
    CONSTRAINT ck_search_runtime_revision CHECK (runtime_revision >= 0)
);

INSERT INTO vui_search_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS vui_search_sources
(
    id              VARCHAR(64) PRIMARY KEY,
    position        BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,
    revision        INTEGER NOT NULL DEFAULT 1,
    name            VARCHAR(100) NOT NULL,
    base_url        TEXT NOT NULL,
    auth_kind       VARCHAR(8) NOT NULL,
    login_secret    TEXT,
    password_secret TEXT,
    account_id      TEXT,
    project_id      TEXT,
    deleted         BOOLEAN NOT NULL DEFAULT FALSE,
    CONSTRAINT ck_search_sources_revision CHECK (revision > 0),
    CONSTRAINT ck_search_sources_auth CHECK (auth_kind IN ('none', 'basic'))
);

CREATE TABLE IF NOT EXISTS vui_source_user_grants
(
    source_id VARCHAR(64) NOT NULL REFERENCES vui_search_sources (id) ON DELETE RESTRICT,
    user_id   UUID NOT NULL REFERENCES vui_auth_users (id) ON DELETE CASCADE,
    PRIMARY KEY (source_id, user_id)
);

CREATE TABLE IF NOT EXISTS vui_source_group_grants
(
    source_id VARCHAR(64) NOT NULL REFERENCES vui_search_sources (id) ON DELETE RESTRICT,
    group_id  UUID NOT NULL REFERENCES vui_auth_groups (id) ON DELETE CASCADE,
    PRIMARY KEY (source_id, group_id)
);

CREATE INDEX IF NOT EXISTS ix_source_user_grants_user_id
    ON vui_source_user_grants (user_id);
CREATE INDEX IF NOT EXISTS ix_source_group_grants_group_id
    ON vui_source_group_grants (group_id);
