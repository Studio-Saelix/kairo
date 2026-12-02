-- Kairo Cloud console token rotation policy (KC-D5aF2). Forward-only: never edit this file.
--
-- Rotation is scheduled rather than per request, so a page that loads several endpoints in
-- parallel keeps one cookie valid. Minting a new token records the replaced hash and a short
-- deadline: an in-flight request with the old cookie is accepted inside it. A replay after the
-- deadline is refused, and a second replay revokes the session.
ALTER TABLE console_sessions
  ADD COLUMN token_issued_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN previous_token_hash bytea
    CHECK (previous_token_hash IS NULL OR octet_length(previous_token_hash) = 32),
  ADD COLUMN previous_token_valid_until timestamptz,
  ADD COLUMN previous_replay_count integer NOT NULL DEFAULT 0;

-- The grace lookup runs on every request that no longer carries the current hash.
CREATE INDEX console_sessions_previous_token_idx
  ON console_sessions (previous_token_hash)
  WHERE previous_token_hash IS NOT NULL;
