CREATE TABLE IF NOT EXISTS vui_auth_users
(
    id            UUID         PRIMARY KEY,
    login         VARCHAR(128) NOT NULL,
    login_key     VARCHAR(256) NOT NULL,
    display_name  VARCHAR(128) NOT NULL,
    provider      VARCHAR(64)  NOT NULL DEFAULT 'local',
    password_hash VARCHAR(512),
    is_active     BOOLEAN      NOT NULL DEFAULT TRUE,
    revision      INTEGER      NOT NULL DEFAULT 1,
    CONSTRAINT uq_auth_users_provider_login UNIQUE (provider, login_key),
    CONSTRAINT ck_auth_users_revision CHECK (revision > 0)
);

CREATE TABLE IF NOT EXISTS vui_auth_groups
(
    id       UUID         PRIMARY KEY,
    name     VARCHAR(128) NOT NULL,
    name_key VARCHAR(256) NOT NULL,
    provider VARCHAR(64)  NOT NULL DEFAULT 'local',
    revision INTEGER      NOT NULL DEFAULT 1,
    CONSTRAINT uq_auth_groups_provider_name UNIQUE (provider, name_key),
    CONSTRAINT ck_auth_groups_revision CHECK (revision > 0)
);

CREATE TABLE IF NOT EXISTS vui_auth_roles
(
    id          UUID         PRIMARY KEY,
    name        VARCHAR(128) NOT NULL,
    name_key    VARCHAR(256) NOT NULL UNIQUE,
    description VARCHAR(512) NOT NULL DEFAULT '',
    builtin     VARCHAR(32)  UNIQUE,
    revision    INTEGER      NOT NULL DEFAULT 1,
    CONSTRAINT ck_auth_roles_revision CHECK (revision > 0),
    CONSTRAINT ck_auth_roles_builtin CHECK (builtin IN ('administrator', 'operator'))
);

CREATE TABLE IF NOT EXISTS vui_auth_memberships
(
    user_id  UUID NOT NULL REFERENCES vui_auth_users (id) ON DELETE CASCADE,
    group_id UUID NOT NULL REFERENCES vui_auth_groups (id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, group_id)
);

CREATE TABLE IF NOT EXISTS vui_auth_user_roles
(
    user_id UUID NOT NULL REFERENCES vui_auth_users (id) ON DELETE CASCADE,
    role_id UUID NOT NULL REFERENCES vui_auth_roles (id) ON DELETE RESTRICT,
    PRIMARY KEY (user_id, role_id)
);

CREATE TABLE IF NOT EXISTS vui_auth_group_roles
(
    group_id UUID NOT NULL REFERENCES vui_auth_groups (id) ON DELETE CASCADE,
    role_id  UUID NOT NULL REFERENCES vui_auth_roles (id) ON DELETE RESTRICT,
    PRIMARY KEY (group_id, role_id)
);

CREATE TABLE IF NOT EXISTS vui_auth_role_permissions
(
    role_id    UUID         NOT NULL REFERENCES vui_auth_roles (id) ON DELETE CASCADE,
    permission VARCHAR(128) NOT NULL,
    PRIMARY KEY (role_id, permission)
);

CREATE TABLE IF NOT EXISTS vui_auth_sessions
(
    id                UUID         PRIMARY KEY,
    user_id           UUID         NOT NULL REFERENCES vui_auth_users (id) ON DELETE CASCADE,
    access_digest     VARCHAR(64)  NOT NULL UNIQUE,
    refresh_digest    VARCHAR(64)  NOT NULL UNIQUE,
    created_at        TIMESTAMPTZ  NOT NULL,
    access_expires_at TIMESTAMPTZ  NOT NULL,
    expires_at        TIMESTAMPTZ  NOT NULL,
    CONSTRAINT ck_auth_sessions_access_expiry CHECK (access_expires_at > created_at),
    CONSTRAINT ck_auth_sessions_expiry CHECK (expires_at > created_at),
    CONSTRAINT ck_auth_sessions_expiry_order CHECK (access_expires_at <= expires_at)
);

CREATE INDEX IF NOT EXISTS ix_vui_auth_memberships_group_id
    ON vui_auth_memberships (group_id);
CREATE INDEX IF NOT EXISTS ix_vui_auth_user_roles_role_id
    ON vui_auth_user_roles (role_id);
CREATE INDEX IF NOT EXISTS ix_vui_auth_group_roles_role_id
    ON vui_auth_group_roles (role_id);
CREATE INDEX IF NOT EXISTS ix_vui_auth_role_permissions_permission
    ON vui_auth_role_permissions (permission);
CREATE INDEX IF NOT EXISTS ix_vui_auth_sessions_user_id
    ON vui_auth_sessions (user_id);

INSERT INTO vui_auth_roles (id, name, name_key, builtin)
VALUES
    ('00000000-0000-0000-0000-000000000001', 'Администратор', 'администратор', 'administrator'),
    ('00000000-0000-0000-0000-000000000002', 'Оператор', 'оператор', 'operator')
ON CONFLICT (id) DO NOTHING;
