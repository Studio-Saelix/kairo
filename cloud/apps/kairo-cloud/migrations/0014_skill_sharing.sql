-- Skill sharing (KC-S1). Forward-only: never edit this file once applied anywhere.
--
-- Names are unique per account among live packages only: a partial unique index, so a tombstone
-- never blocks a later package of the same name, while a tombstoned id is never reused.
-- Packages are tombstoned, never deleted, so revoking a share or deleting a package keeps the
-- audit trail (shares keep a revoked_at, versions stay). Account deletion is the only cascade;
-- audit_events has no foreign key to these tables, so the ledger outlives the rows it describes.

CREATE TABLE skill_packages (
  -- Client-generated (it is part of archive identity), so never a uuid default.
  id text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{1,128}$'),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  -- The archive's bundle-name grammar: the server must accept every name the installer accepts.
  name text NOT NULL CHECK (
    name ~ '^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$'
    AND position('--' in name) = 0
    AND position('..' in name) = 0
  ),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 4096),
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

-- At most one live package per (account, name); tombstones stay out of the way.
CREATE UNIQUE INDEX skill_packages_live_name_key
  ON skill_packages (account_id, name)
  WHERE deleted_at IS NULL;
CREATE INDEX skill_packages_owner_created_idx
  ON skill_packages (account_id, created_at DESC, id DESC);

CREATE TABLE skill_package_versions (
  id text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{1,128}$'),
  package_id text NOT NULL REFERENCES skill_packages (id) ON DELETE CASCADE,
  archive_sha256 text NOT NULL CHECK (archive_sha256 ~ '^[a-f0-9]{64}$'),
  compressed_bytes bigint NOT NULL CHECK (compressed_bytes BETWEEN 1 AND 41943040),
  package_digest text NOT NULL CHECK (package_digest ~ '^[a-f0-9]{64}$'),
  manifest jsonb NOT NULL CHECK (jsonb_typeof(manifest) = 'object'),
  release_notes text NOT NULL DEFAULT '' CHECK (char_length(release_notes) <= 10000),
  -- Points at the immutable blob; content-addressed, never rewritten.
  storage_key text NOT NULL CHECK (char_length(storage_key) BETWEEN 1 AND 512),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- The same archive is one version per package.
  UNIQUE (package_id, archive_sha256)
);
-- Newest-first listing with a stable tie-break, as the client reads it.
CREATE INDEX skill_package_versions_package_created_idx
  ON skill_package_versions (package_id, created_at DESC, id DESC);
-- Blob sweeps ask which keys a live version still needs.
CREATE INDEX skill_package_versions_storage_key_idx
  ON skill_package_versions (storage_key);

-- Versions are immutable once written; the runtime role may not rewrite one either.
CREATE FUNCTION skill_package_versions_immutable() RETURNS trigger
LANGUAGE plpgsql AS $immutable$
BEGIN
  RAISE EXCEPTION 'skill package versions are immutable'
    USING ERRCODE = 'restrict_violation';
END
$immutable$;

CREATE TRIGGER skill_package_versions_no_update
  BEFORE UPDATE ON skill_package_versions
  FOR EACH ROW EXECUTE FUNCTION skill_package_versions_immutable();

CREATE TABLE skill_package_uploads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  expected_sha256 text NOT NULL CHECK (expected_sha256 ~ '^[a-f0-9]{64}$'),
  expected_bytes bigint NOT NULL CHECK (expected_bytes BETWEEN 1 AND 41943040),
  quarantine_key text NOT NULL CHECK (char_length(quarantine_key) BETWEEN 1 AND 512),
  -- Set when the signed policy was posted; a second post is refused, so a policy is single use.
  received_at timestamptz,
  received_bytes bigint CHECK (received_bytes IS NULL OR received_bytes >= 0),
  expires_at timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending', 'finalized', 'failed', 'expired')),
  failure_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at),
  CHECK ((state = 'failed') = (failure_code IS NOT NULL))
);
CREATE INDEX skill_package_uploads_account_idx
  ON skill_package_uploads (account_id, created_at DESC);
-- Expiry sweep (and the quota reservation) only ever looks at pending rows.
CREATE INDEX skill_package_uploads_expiry_idx
  ON skill_package_uploads (expires_at)
  WHERE state = 'pending';

-- One state machine: a row leaves `pending` exactly once, for finalized, failed or expired, and
-- never leaves a terminal state. Receipt is the only in-place update a pending row accepts.
CREATE FUNCTION skill_package_uploads_transition() RETURNS trigger
LANGUAGE plpgsql AS $transition$
BEGIN
  IF OLD.state <> 'pending' AND NEW.state <> OLD.state THEN
    RAISE EXCEPTION 'skill upload % is already %', OLD.id, OLD.state
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.state <> 'pending' AND NEW.state NOT IN ('finalized', 'failed', 'expired') THEN
    RAISE EXCEPTION 'skill upload % has no state %', OLD.id, NEW.state
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.received_at IS NOT NULL AND OLD.received_at IS NOT NULL
     AND NEW.received_at IS DISTINCT FROM OLD.received_at THEN
    RAISE EXCEPTION 'skill upload % was already received', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END
$transition$;

CREATE TRIGGER skill_package_uploads_transition
  BEFORE UPDATE ON skill_package_uploads
  FOR EACH ROW EXECUTE FUNCTION skill_package_uploads_transition();

CREATE TABLE skill_shares (
  -- 192 random bits, base64url: the id is the whole capability.
  id text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{1,128}$'),
  package_id text NOT NULL REFERENCES skill_packages (id) ON DELETE CASCADE,
  pinned_version_id text REFERENCES skill_package_versions (id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Delete revokes; the row stays so the audit trail survives.
  revoked_at timestamptz,
  url text NOT NULL CHECK (char_length(url) BETWEEN 1 AND 1024)
);
CREATE INDEX skill_shares_package_created_idx
  ON skill_shares (package_id, created_at DESC, id DESC)
  WHERE revoked_at IS NULL;
CREATE INDEX skill_shares_pinned_version_idx
  ON skill_shares (pinned_version_id)
  WHERE pinned_version_id IS NOT NULL;

CREATE TABLE skill_idempotency (
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  key text NOT NULL CHECK (char_length(key) BETWEEN 1 AND 255),
  request_sha256 bytea NOT NULL CHECK (octet_length(request_sha256) = 32),
  kind text NOT NULL CHECK (kind IN ('upload', 'finalize', 'share')),
  resource_id text NOT NULL CHECK (resource_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, key)
);

-- The runtime role appends versions and never rewrites them. The trigger covers the owner too.
-- Every other grant comes from the default privileges in 0008/0009; roles are optional so local
-- runs and tests without them keep working.
DO $skill_grants$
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

  EXECUTE format('REVOKE UPDATE ON %I.skill_package_versions FROM %I', app_schema, app_role);
END
$skill_grants$;
