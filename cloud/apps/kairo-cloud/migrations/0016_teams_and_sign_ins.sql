-- Teams, sign-ins tied to one machine, and a paired server's request to join (ADR-0013).
-- Forward-only: never edit this file once applied anywhere.

CREATE TABLE teams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Null only for the team that goes by AUTH_ORG_NAME.
  name text CHECK (char_length(name) BETWEEN 1 AND 128),
  -- Goes by AUTH_ORG_ID instead of its own id: Kairo forgets which artifacts it shared when that changes.
  uses_configured_org boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (name IS NOT NULL OR uses_configured_org)
);
CREATE UNIQUE INDEX teams_configured_org_idx ON teams (uses_configured_org) WHERE uses_configured_org;

CREATE TABLE team_members (
  team_id uuid NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (team_id, account_id),
  -- One team per person for now.
  UNIQUE (account_id)
);

-- A team made for an account that exists takes the account's id, which its work already names as its team.
INSERT INTO teams (id, name, uses_configured_org, created_at)
SELECT id,
       CASE WHEN first THEN NULL
            ELSE left(COALESCE(NULLIF(btrim(display_name), ''), split_part(email::text, '@', 1)), 128) END,
       first,
       created_at
  FROM (SELECT *, row_number() OVER (ORDER BY created_at, id) = 1 AS first FROM accounts) AS account;
INSERT INTO team_members (team_id, account_id, joined_at) SELECT id, id, created_at FROM accounts;

ALTER TABLE host_work
  ADD CONSTRAINT host_work_team_fkey FOREIGN KEY (team_id) REFERENCES teams (id) ON DELETE CASCADE;

ALTER TABLE session_families
  ADD COLUMN client_id text NOT NULL DEFAULT 'orca-desktop',
  -- The one machine this sign-in connects, set the first time it does.
  ADD COLUMN machine_id text,
  -- What a server called itself when it asked to join.
  ADD COLUMN machine_label text,
  ADD COLUMN machine_platform text;
UPDATE session_families SET client_id = 'kairo-console'
 WHERE id IN (SELECT family_id FROM console_sessions);
CREATE INDEX session_families_machine_idx ON session_families (account_id, machine_id)
  WHERE revoked_at IS NULL;

CREATE TABLE server_sign_in_requests (
  -- In the link a person opens. It names the request and grants nothing.
  id text PRIMARY KEY CHECK (id ~ '^[A-Z2-9]{12}$'),
  -- Held by the server that asked; only it can collect the answer.
  claim_hash bytea NOT NULL CHECK (octet_length(claim_hash) = 32),
  user_code text NOT NULL CHECK (user_code ~ '^[A-Z2-9]{4}-[A-Z2-9]{4}$'),
  scope text NOT NULL,
  code_challenge text NOT NULL,
  state text NOT NULL,
  nonce text NOT NULL,
  local_profile_id text NOT NULL,
  machine_label text NOT NULL,
  machine_platform text NOT NULL,
  -- The account the server says it is signed in to now.
  previous_user_id text,
  -- The desktop sign-in that says it started this request.
  confirmed_by uuid REFERENCES session_families (id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'refused', 'cancelled', 'claimed')),
  account_id uuid REFERENCES accounts (id) ON DELETE CASCADE,
  wrong_codes integer NOT NULL DEFAULT 0,
  code_hash bytea UNIQUE,
  polled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  CHECK (status NOT IN ('approved', 'claimed') OR account_id IS NOT NULL)
);
CREATE INDEX server_sign_in_requests_expiry_idx ON server_sign_in_requests (expires_at);

ALTER TABLE host_work_reports
  ADD COLUMN host_name text,
  ADD COLUMN runs_work boolean;

-- The console names the machine an audit row is about; `detail` stays out of reach.
DO $audit_grant$
DECLARE
  app_role text := coalesce(nullif(current_setting('kairo.app_role', true), ''), 'kairo_app');
BEGIN
  IF app_role = current_user OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app_role) THEN
    RETURN;
  END IF;
  EXECUTE format(
    'GRANT SELECT (machine_id) ON %I.audit_events TO %I', current_schema(), app_role
  );
END
$audit_grant$;
