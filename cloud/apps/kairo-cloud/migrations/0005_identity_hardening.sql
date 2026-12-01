-- Identity hardening (KC-I1F): TOTP replay, grace-replay bookkeeping, retention lookups.
-- Forward-only: never edit this file once applied anywhere.

-- The last accepted TOTP step; a code from a step at or before this value is a replay.
ALTER TABLE accounts ADD COLUMN totp_last_step bigint;

-- Set when a used refresh token was answered once inside the 60 s grace window. A second
-- replay of the same predecessor revokes the family instead of returning the successor again.
ALTER TABLE refresh_tokens ADD COLUMN grace_replayed_at timestamptz;

-- Retention sweep: prune expired refresh tokens without a table scan.
CREATE INDEX refresh_tokens_expires_idx ON refresh_tokens (expires_at);

-- Every access token is checked against its live session row by `access_jti`.
CREATE INDEX sessions_access_jti_idx ON sessions (access_jti) WHERE access_jti IS NOT NULL;

-- Retention sweep: prune audit rows older than 90 days without a table scan.
CREATE INDEX audit_events_created_idx ON audit_events (created_at);
