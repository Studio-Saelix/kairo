-- Connector queue bookkeeping (cloud/docs/kc-001/architecture.md §7).
-- Forward-only: never edit this file once applied anywhere.

-- The highest event batch seq applied for this host's current hello. Event bodies are never stored.
ALTER TABLE connector_hosts ADD COLUMN events_seq bigint NOT NULL DEFAULT 0 CHECK (events_seq >= 0);

-- Polls look for the oldest open row per conversation; the existing open index already covers it.
CREATE INDEX deliveries_open_created_idx ON deliveries (account_id, machine_id, created_at)
  WHERE state IN ('queued', 'received');
