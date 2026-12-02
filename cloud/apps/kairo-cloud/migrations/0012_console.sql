-- Kairo Cloud console (KC-D5a). Forward-only: never edit this file once applied anywhere.
--
-- A console session is a server-side browser credential: the cookie carries an opaque token and
-- only its SHA-256 is stored. Each row hangs off a session family, so the existing account-disable
-- and family-revocation paths end console sessions with desktop ones.
CREATE TABLE console_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  family_id uuid NOT NULL REFERENCES session_families (id) ON DELETE CASCADE,
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  user_agent text,
  ip inet,
  CHECK (expires_at > created_at)
);
CREATE INDEX console_sessions_account_live_idx
  ON console_sessions (account_id)
  WHERE revoked_at IS NULL;
CREATE INDEX console_sessions_family_idx ON console_sessions (family_id);

-- The console shows audit rows as kind plus time, never their detail JSON. The runtime role already
-- lost table-level SELECT in 0008; grant only the three columns the console reads. `SELECT *` and a
-- read of `detail` stay refused. Roles and the schema are resolved the same way as 0008/0009, so
-- local runs and tests without the production roles keep working.
DO $console_grant$
DECLARE
  app_role text := coalesce(nullif(current_setting('kairo.app_role', true), ''), 'kairo_app');
  app_schema text := current_schema();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app_role) THEN
    RETURN;
  END IF;
  IF app_role = current_user THEN
    RETURN;
  END IF;

  EXECUTE format(
    'GRANT SELECT (kind, created_at, account_id) ON %I.audit_events TO %I',
    app_schema, app_role
  );
END
$console_grant$;
