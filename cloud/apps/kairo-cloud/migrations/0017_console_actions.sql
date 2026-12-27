-- What the console may ask of a host, and the automations a host shows there (ADR-0014).
-- Forward-only: never edit this file once applied anywhere.

ALTER TABLE host_work DROP CONSTRAINT host_work_kind_check;
ALTER TABLE host_work ADD CONSTRAINT host_work_kind_check
  CHECK (kind IN ('bot', 'objective', 'task', 'item', 'automation'));

-- Whether its owner lets the console act there. Null from a Kairo that can't take actions at all.
ALTER TABLE host_work_reports ADD COLUMN takes_actions boolean;

-- An action is a delivery like any other. What a person wrote is sealed in it, and leaves with its end.
ALTER TABLE deliveries ADD CONSTRAINT deliveries_console_text_check
  CHECK (kind <> 'console_action' OR settled_at IS NULL OR NOT payload ? 'sealed');
CREATE INDEX deliveries_console_idx ON deliveries (account_id, created_at DESC)
  WHERE kind = 'console_action';
