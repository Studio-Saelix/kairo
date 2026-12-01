-- Connector host-key proofs (architecture.md §5): a leaked machine id alone cannot mint a token.
-- Forward-only: never edit this file once applied anywhere.

-- First-use (TOFU) binding of an Ed25519 public key to (account, machine). A key belongs to one
-- install; a different key is refused until a fresh sign-in authorises a reset.
CREATE TABLE host_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  machine_id text NOT NULL CHECK (machine_id <> ''),
  -- base64url of the Ed25519 public key's 32-byte x coordinate, as the client exports it.
  public_key text NOT NULL CHECK (public_key <> ''),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  UNIQUE (account_id, machine_id, public_key),
  FOREIGN KEY (account_id, machine_id)
    REFERENCES machines (account_id, machine_id) ON DELETE CASCADE
);
CREATE INDEX host_keys_account_live_idx ON host_keys (account_id) WHERE revoked_at IS NULL;

-- Single-use proof nonces. Short-lived and pruned by the retention job; PK rejects a replay.
CREATE TABLE host_key_nonces (
  nonce text PRIMARY KEY CHECK (nonce <> ''),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  machine_id text NOT NULL CHECK (machine_id <> ''),
  used_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  CHECK (expires_at > used_at)
);
CREATE INDEX host_key_nonces_expiry_idx ON host_key_nonces (expires_at);
