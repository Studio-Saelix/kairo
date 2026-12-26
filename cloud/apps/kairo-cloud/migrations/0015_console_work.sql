-- What each host's bots are doing, for the console (ADR-0012). Forward-only: never edit this file
-- once applied anywhere.

-- The newest report per host. reported_at is how fresh every fact from that host is.
CREATE TABLE host_work_reports (
  account_id uuid NOT NULL,
  machine_id text NOT NULL,
  epoch uuid NOT NULL,
  seq bigint NOT NULL CHECK (seq >= 0),
  left_out integer NOT NULL DEFAULT 0 CHECK (left_out >= 0),
  reported_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, machine_id),
  FOREIGN KEY (account_id, machine_id) REFERENCES machines (account_id, machine_id) ON DELETE CASCADE
);

CREATE TABLE host_work (
  account_id uuid NOT NULL,
  machine_id text NOT NULL,
  record_id text NOT NULL CHECK (char_length(record_id) BETWEEN 1 AND 200),
  -- A team is one account until teams exist; the column is here because it can't be added to old rows.
  team_id uuid NOT NULL,
  -- The bot or person behind the record.
  cause jsonb NOT NULL CHECK (jsonb_typeof(cause) = 'object'),
  kind text NOT NULL CHECK (kind IN ('bot', 'objective', 'task', 'item')),
  record jsonb NOT NULL CHECK (jsonb_typeof(record) = 'object'),
  -- The open question, sealed with TOKEN_ENCRYPTION_KEY. Its text is never stored readable.
  question bytea,
  reported_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  PRIMARY KEY (account_id, machine_id, record_id),
  FOREIGN KEY (account_id, machine_id)
    REFERENCES host_work_reports (account_id, machine_id) ON DELETE CASCADE
);
CREATE INDEX host_work_closed_idx ON host_work (closed_at) WHERE closed_at IS NOT NULL;
