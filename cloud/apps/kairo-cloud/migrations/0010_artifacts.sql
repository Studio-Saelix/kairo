-- Artifacts (KC-D4). Forward-only: never edit this file once applied anywhere.
--
-- Rows are soft-deleted so a slug is never reused: an old link keeps answering 404 instead of
-- showing a different owner's document. The daily sweep removes blobs, never rows.
-- Grants for the runtime and backup roles come from the default privileges set in 0008/0009.

CREATE TABLE artifacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  -- 26 base32 characters (a-z2-7) carry 130 bits of slug entropy.
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z2-7]{26}$'),
  title text CHECK (title IS NULL OR char_length(title) BETWEEN 1 AND 512),
  original_file_name text CHECK (
    original_file_name IS NULL OR char_length(original_file_name) BETWEEN 1 AND 512
  ),
  source_content_type text NOT NULL CHECK (source_content_type IN ('text/html', 'text/markdown')),
  byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 10485760),
  current_version integer NOT NULL DEFAULT 1 CHECK (current_version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  deleted_at timestamptz
);

-- The list page: one account's live artifacts, newest first, keyset-paginated on (created_at, id).
CREATE INDEX artifacts_owner_page_idx ON artifacts (account_id, created_at DESC, id DESC)
  WHERE deleted_at IS NULL;
CREATE INDEX artifacts_expiry_idx ON artifacts (expires_at);

CREATE TABLE artifact_edit_tokens (
  artifact_id uuid PRIMARY KEY REFERENCES artifacts(id) ON DELETE CASCADE,
  token_hash bytea NOT NULL
);

CREATE TABLE artifact_idempotency (
  account_id uuid NOT NULL,
  key text NOT NULL CHECK (char_length(key) BETWEEN 1 AND 255),
  request_sha256 bytea NOT NULL,
  artifact_id uuid NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, key)
);

CREATE INDEX artifact_idempotency_artifact_idx ON artifact_idempotency (artifact_id);
