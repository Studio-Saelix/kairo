-- Connector queue hardening (cloud/docs/kc-001/architecture.md §7).
-- Forward-only: never edit this file once applied anywhere.

-- The poll head is the lowest queued seq per conversation, independent of leases and received rows;
-- a partial index keeps that lookup from scanning a conversation's received history.
CREATE INDEX deliveries_queued_head_idx ON deliveries (account_id, machine_id, conversation_key, seq)
  WHERE state = 'queued';
