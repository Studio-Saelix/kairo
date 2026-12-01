-- Kairo Cloud initial schema (cloud/docs/kc-001/architecture.md §5-§9).
-- Forward-only: never edit this file once applied anywhere; the runner refuses a changed checksum.
-- Runs inside one transaction, so it must not use CREATE INDEX CONCURRENTLY or its own BEGIN/COMMIT.

-- Case-insensitive email. Installed in public so it resolves on the default search_path.
CREATE EXTENSION IF NOT EXISTS citext WITH SCHEMA public;

-- Accounts are created by an operator command, never by public sign-up.
CREATE TABLE accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email citext NOT NULL UNIQUE,
  display_name text,
  -- scrypt hash in a self-describing string (algorithm, parameters, salt, hash).
  password_hash text NOT NULL,
  -- TOTP is mandatory (architecture.md §5). Encrypted with TOKEN_ENCRYPTION_KEY, never plaintext.
  totp_secret bytea NOT NULL,
  disabled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz
);

-- One row per signed-in desktop session (OAuth2 code + PKCE). Refresh tokens rotate.
CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  -- SHA-256 of the opaque refresh token; the token itself is never stored.
  refresh_token_hash bytea NOT NULL UNIQUE CHECK (octet_length(refresh_token_hash) = 32),
  -- jti of the newest access token, so revoking the session can reject it before it expires.
  access_jti uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  user_agent text,
  ip inet,
  CHECK (expires_at > created_at)
);
CREATE INDEX sessions_account_live_idx ON sessions (account_id) WHERE revoked_at IS NULL;

-- One-use authorization codes (60 s), bound to the PKCE challenge and redirect URI.
CREATE TABLE auth_codes (
  -- SHA-256 of the code handed to the browser.
  code_hash bytea PRIMARY KEY CHECK (octet_length(code_hash) = 32),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  -- The desktop's per-install id, when the request carried one. Authorize does not (only the
  -- paired-host sign-in does), and the machine row is created later at connector-token mint, so
  -- this is nullable and deliberately not a foreign key.
  machine_id text CHECK (machine_id IS NULL OR machine_id <> ''),
  -- S256 PKCE challenge; the verifier must hash to it at redemption.
  code_challenge text NOT NULL,
  redirect_uri text NOT NULL,
  nonce text,
  scope text NOT NULL,
  local_profile_id text,
  expires_at timestamptz NOT NULL,
  -- Set on first redemption; a second redemption must fail.
  consumed_at timestamptz
);
CREATE INDEX auth_codes_expires_idx ON auth_codes (expires_at);

-- Desktop installs registered to an account; connector tokens are minted only for live rows.
CREATE TABLE machines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  machine_id text NOT NULL CHECK (machine_id <> ''),
  name text,
  platform text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz,
  revoked_at timestamptz,
  -- The (sub, mid) pair every connector request is scoped by.
  UNIQUE (account_id, machine_id)
);

-- The latest hello snapshot per host. A row exists only after the first hello.
CREATE TABLE connector_hosts (
  account_id uuid NOT NULL,
  machine_id text NOT NULL,
  -- Monotonic per host; a request carrying an older value gets 409 hello_required.
  hello_rev bigint NOT NULL CHECK (hello_rev > 0),
  hello_received_at timestamptz NOT NULL,
  hello jsonb NOT NULL CHECK (jsonb_typeof(hello) = 'object'),
  last_poll_at timestamptz,
  PRIMARY KEY (account_id, machine_id),
  FOREIGN KEY (account_id, machine_id) REFERENCES machines (account_id, machine_id) ON DELETE CASCADE
);

-- Bots and trigger rules from the hello, replaced together with it.
CREATE TABLE host_bots (
  account_id uuid NOT NULL,
  machine_id text NOT NULL,
  bot_id text NOT NULL,
  record jsonb NOT NULL CHECK (jsonb_typeof(record) = 'object'),
  PRIMARY KEY (account_id, machine_id, bot_id),
  FOREIGN KEY (account_id, machine_id)
    REFERENCES connector_hosts (account_id, machine_id) ON DELETE CASCADE
);

CREATE TABLE host_triggers (
  account_id uuid NOT NULL,
  machine_id text NOT NULL,
  trigger_id text NOT NULL,
  automation_id text NOT NULL,
  source text NOT NULL,
  event text NOT NULL,
  rule jsonb NOT NULL CHECK (jsonb_typeof(rule) = 'object'),
  PRIMARY KEY (account_id, machine_id, trigger_id),
  FOREIGN KEY (account_id, machine_id)
    REFERENCES connector_hosts (account_id, machine_id) ON DELETE CASCADE
);
-- Webhook matching looks up every rule for an account's (source, event) across its hosts.
CREATE INDEX host_triggers_match_idx ON host_triggers (account_id, source, event);

-- The delivery queue (architecture.md §7): per-conversation FIFO, 30 s leases, settle on 'done'.
CREATE TABLE deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL,
  machine_id text NOT NULL,
  conversation_key text NOT NULL,
  -- Position within the conversation; only the lowest unsettled seq is handed out.
  seq bigint NOT NULL CHECK (seq > 0),
  kind text NOT NULL,
  -- source:event.key. Scoped to (account, machine) so a webhook redelivery cannot enqueue twice.
  dedupe_key text NOT NULL,
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'received', 'done', 'expired')),
  -- NULL or past means the row may be handed out again.
  lease_until timestamptz,
  expires_at timestamptz NOT NULL,
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz,
  -- Settled rows always carry settled_at and open rows never do, so pruning can trust it.
  CHECK ((state IN ('done', 'expired')) = (settled_at IS NOT NULL)),
  -- Deliveries outlive hello snapshots, so they reference the machine, not connector_hosts.
  FOREIGN KEY (account_id, machine_id) REFERENCES machines (account_id, machine_id) ON DELETE CASCADE,
  UNIQUE (account_id, machine_id, dedupe_key),
  UNIQUE (account_id, machine_id, conversation_key, seq)
);
-- Poll: the open rows for one host in conversation order. now() cannot appear in an index
-- predicate, so the lease check runs at query time against this much smaller set.
CREATE INDEX deliveries_open_idx ON deliveries (account_id, machine_id, conversation_key, seq)
  WHERE state IN ('queued', 'received');
-- Expiry sweep over open rows.
CREATE INDEX deliveries_open_expiry_idx ON deliveries (expires_at)
  WHERE state IN ('queued', 'received');
-- Retention pruning of settled rows.
CREATE INDEX deliveries_settled_idx ON deliveries (settled_at) WHERE settled_at IS NOT NULL;

-- Webhook replay protection. The key is derived from SIGNED payload content
-- (`<object>.id:<action>:<sha or review id>`), never from the unsigned delivery header: a captured
-- body replayed under a fresh GUID must still collapse onto the same row (architecture.md §8).
CREATE TABLE webhook_deliveries (
  provider text NOT NULL,
  -- Signed-content key. The provider's delivery id is audit metadata only.
  content_key text NOT NULL,
  delivery_id text,
  -- NULL when the delivery could not be resolved to an account (unknown installation).
  account_id uuid REFERENCES accounts (id) ON DELETE SET NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  outcome text NOT NULL,
  PRIMARY KEY (provider, content_key)
);
CREATE INDEX webhook_deliveries_received_idx ON webhook_deliveries (received_at);
CREATE INDEX webhook_deliveries_delivery_id_idx ON webhook_deliveries (provider, delivery_id);

-- A GitHub user identity linked to an account through the App's user authorization. GitHub user
-- tokens are deliberately absent: the connect trip discards them once the id and login are known
-- (architecture.md §8).
CREATE TABLE github_links (
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  github_user_id bigint NOT NULL,
  login text NOT NULL,
  email text,
  linked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, github_user_id)
);

-- App installations an account can receive events from. Keyed on both columns because the same
-- installation can be visible to more than one account.
CREATE TABLE github_installations (
  installation_id bigint NOT NULL,
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  target_type text NOT NULL CHECK (target_type IN ('User', 'Organization')),
  target_login text NOT NULL,
  -- Events for a suspended installation are dropped.
  suspended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (installation_id, account_id)
);

-- Append-only security log (sign-in, token mint, link/unlink, hello, delivery outcome, webhook
-- rejects). No foreign keys, so entries outlive the rows they describe; retained 90 days.
CREATE TABLE audit_events (
  id bigserial PRIMARY KEY,
  account_id uuid,
  machine_id text,
  kind text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(detail) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_events_account_created_idx ON audit_events (account_id, created_at);
