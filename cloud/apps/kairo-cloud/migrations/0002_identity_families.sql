-- Refresh-token families (architecture.md §5): rotation, 60 s replay grace, reuse revocation.
-- Forward-only: never edit this file once applied anywhere.

-- One row per sign-in. Revoking it ends every refresh token descended from the same sign-in.
CREATE TABLE session_families (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  revoked_reason text
);
CREATE INDEX session_families_account_live_idx
  ON session_families (account_id)
  WHERE revoked_at IS NULL;

-- The rotation chain. token_hash is the only lookup key; token_ciphertext exists for the 60 s
-- grace that must answer a replay with the same successor, and is cleared once the token is spent.
CREATE TABLE refresh_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id uuid NOT NULL REFERENCES session_families (id) ON DELETE CASCADE,
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  token_ciphertext bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  successor_id uuid REFERENCES refresh_tokens (id) ON DELETE SET NULL,
  CHECK (expires_at > created_at)
);
CREATE INDEX refresh_tokens_family_idx ON refresh_tokens (family_id);

-- sessions keeps access-token bookkeeping; the refresh credential now lives in refresh_tokens.
ALTER TABLE sessions ADD COLUMN family_id uuid REFERENCES session_families (id) ON DELETE CASCADE;
ALTER TABLE sessions ALTER COLUMN refresh_token_hash DROP NOT NULL;
CREATE UNIQUE INDEX sessions_family_idx ON sessions (family_id) WHERE family_id IS NOT NULL;

-- Authorize binds the code to the client and state handed to the browser; 0001 predates both.
ALTER TABLE auth_codes ADD COLUMN client_id text;
ALTER TABLE auth_codes ADD COLUMN state text;
