-- GitHub connect trips and multi-user links (cloud/docs/kc-001/architecture.md §8).
-- Forward-only: never edit this file once applied anywhere.

-- One row per connect trip from POST /v1/connector/github/connect. The row becomes the pending link
-- once GitHub's callback has read the user and installation list; redeem moves it to github_links and
-- deletes it. No token column exists: GitHub's user token is discarded in the callback.
CREATE TABLE github_pending_links (
  trip_id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  machine_id text NOT NULL,
  loopback_port int CHECK (loopback_port IS NULL OR loopback_port BETWEEN 1024 AND 65535),
  loopback_nonce text CHECK (
    loopback_nonce IS NULL OR loopback_nonce ~ '^[A-Za-z0-9_-]{43}$'
  ),
  -- addAccess from the start body, kept until redeem decides the install outcome.
  add_access jsonb CHECK (add_access IS NULL OR jsonb_typeof(add_access) = 'object'),
  -- SHA-256 of the OAuth state; the state itself lives only in the browser cookie.
  state_hash bytea CHECK (state_hash IS NULL OR octet_length(state_hash) = 32),
  -- SHA-256 of the loopback result code. Set only after a successful callback.
  code_hash bytea CHECK (code_hash IS NULL OR octet_length(code_hash) = 32),
  -- {userId, login, name, email?} read from GET /user.
  account_link jsonb CHECK (account_link IS NULL OR jsonb_typeof(account_link) = 'object'),
  installation_ids bigint[],
  -- [{installationId, accountLogin, accountType}] from GET /user/installations.
  installation_details jsonb,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((loopback_port IS NULL) = (loopback_nonce IS NULL)),
  CHECK (expires_at > created_at)
);
-- A callback finds its trip by the state hash GitHub returns; only one live row may hold it.
CREATE UNIQUE INDEX github_pending_links_state_idx ON github_pending_links (state_hash)
  WHERE state_hash IS NOT NULL;
CREATE UNIQUE INDEX github_pending_links_code_idx ON github_pending_links (code_hash)
  WHERE code_hash IS NOT NULL;
CREATE INDEX github_pending_links_expires_idx ON github_pending_links (expires_at);

-- Display data and the per-link default bot the state route reports.
ALTER TABLE github_links ADD COLUMN name text;
ALTER TABLE github_links ADD COLUMN default_bot_id text;

-- github_installations becomes one row per (installation, account, linked GitHub user): a single
-- installation can be visible to more than one linked user of the same Orca account.
ALTER TABLE github_installations ADD COLUMN github_user_id bigint NOT NULL DEFAULT 0;
ALTER TABLE github_installations ADD COLUMN repository_selection text;
-- Null when the App may use every repository of that account.
ALTER TABLE github_installations ADD COLUMN repositories jsonb;
ALTER TABLE github_installations DROP CONSTRAINT github_installations_pkey;
ALTER TABLE github_installations
  ADD PRIMARY KEY (installation_id, account_id, github_user_id);
CREATE INDEX github_installations_account_user_idx
  ON github_installations (account_id, github_user_id);

-- The App's own bot account, resolved once from GET /users/<app-slug>[bot] for the matcher.
CREATE TABLE github_app_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  app_bot_user_id bigint,
  updated_at timestamptz NOT NULL DEFAULT now()
);
