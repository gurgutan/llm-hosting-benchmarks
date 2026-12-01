CREATE TABLE IF NOT EXISTS vui_auth_login_limits
(
    bucket_key VARCHAR(70) PRIMARY KEY,
    attempts   INTEGER NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT ck_auth_login_limit_key
        CHECK (bucket_key = 'global' OR bucket_key ~ '^login:[0-9a-f]{64}$'),
    CONSTRAINT ck_auth_login_limit_attempts CHECK (attempts >= 0)
);

CREATE INDEX IF NOT EXISTS ix_auth_login_limits_expiry
    ON vui_auth_login_limits (expires_at);

INSERT INTO vui_auth_login_limits (bucket_key, attempts, expires_at)
VALUES ('global', 0, clock_timestamp())
ON CONFLICT (bucket_key) DO NOTHING;
