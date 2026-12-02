export const MIOTSU_OBJECTIVE_RUNS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS miotsu_objective_runs (
  installation_id TEXT NOT NULL,
  api_origin TEXT NOT NULL,
  account TEXT NOT NULL,
  objective_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  graph_version TEXT NOT NULL,
  principal_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  claim_id TEXT,
  execution_ref TEXT NOT NULL,
  claim_key TEXT NOT NULL,
  branch TEXT NOT NULL,
  execution_target TEXT NOT NULL,
  objective_version INTEGER NOT NULL,
  objective_status TEXT NOT NULL,
  claim_state TEXT,
  started INTEGER NOT NULL DEFAULT 0,
  connection_state TEXT NOT NULL DEFAULT 'connected',
  last_reported_state TEXT,
  last_status_key TEXT,
  last_status_hash TEXT,
  last_successful_sync_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (installation_id, objective_id, revision)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_miotsu_objective_runs_run
  ON miotsu_objective_runs(run_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_miotsu_objective_runs_execution_ref
  ON miotsu_objective_runs(installation_id, execution_ref);
CREATE INDEX IF NOT EXISTS idx_miotsu_objective_runs_active
  ON miotsu_objective_runs(connection_state, objective_status);
CREATE TABLE IF NOT EXISTS miotsu_objective_receipts (
  installation_id TEXT NOT NULL,
  objective_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  receipt_id TEXT NOT NULL,
  issue_id INTEGER NOT NULL,
  issue_kind TEXT NOT NULL,
  outcome TEXT NOT NULL,
  submitted_at TEXT NOT NULL,
  PRIMARY KEY (installation_id, objective_id, revision, receipt_id)
);
CREATE INDEX IF NOT EXISTS idx_miotsu_objective_receipts_issue
  ON miotsu_objective_receipts(installation_id, objective_id, revision, issue_id);
`
