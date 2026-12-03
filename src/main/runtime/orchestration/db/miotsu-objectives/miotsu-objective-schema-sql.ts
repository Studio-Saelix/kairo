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
  repository TEXT NOT NULL DEFAULT '',
  base_branch TEXT NOT NULL DEFAULT '',
  execution_target TEXT NOT NULL,
  objective_version INTEGER NOT NULL,
  objective_status TEXT NOT NULL,
  claim_state TEXT,
  claim_version INTEGER,
  consumer_id TEXT,
  credential_fingerprint TEXT NOT NULL DEFAULT '',
  execution_owner_id TEXT,
  started INTEGER NOT NULL DEFAULT 0,
  connection_state TEXT NOT NULL DEFAULT 'connected',
  last_reported_state TEXT,
  last_status_key TEXT,
  last_status_hash TEXT,
  last_status_state TEXT,
  last_status_message TEXT,
  last_completion_key TEXT,
  last_completion_receipts TEXT,
  last_successful_sync_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (installation_id, api_origin, account, objective_id, revision)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_miotsu_objective_runs_run
  ON miotsu_objective_runs(run_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_miotsu_objective_runs_execution_ref
  ON miotsu_objective_runs(installation_id, execution_ref);
CREATE INDEX IF NOT EXISTS idx_miotsu_objective_runs_active
  ON miotsu_objective_runs(connection_state, objective_status);
CREATE TABLE IF NOT EXISTS miotsu_objective_claim_intents (
  installation_id TEXT NOT NULL,
  api_origin TEXT NOT NULL,
  account TEXT NOT NULL,
  objective_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  graph_version TEXT NOT NULL,
  execution_ref TEXT NOT NULL,
  claim_key TEXT NOT NULL,
  branch TEXT NOT NULL,
  repository TEXT NOT NULL,
  base_branch TEXT NOT NULL,
  execution_target TEXT NOT NULL,
  credential_fingerprint TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending',
  run_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (installation_id, api_origin, account, objective_id, revision, graph_version)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_miotsu_objective_claim_intents_ref
  ON miotsu_objective_claim_intents(installation_id, execution_ref)
  WHERE state <> 'abandoned';
CREATE INDEX IF NOT EXISTS idx_miotsu_objective_claim_intents_pending
  ON miotsu_objective_claim_intents(state, updated_at);
CREATE TABLE IF NOT EXISTS miotsu_objective_leases (
  installation_id TEXT NOT NULL,
  api_origin TEXT NOT NULL,
  account TEXT NOT NULL,
  objective_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  owner_run_id TEXT NOT NULL,
  lease_token TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (installation_id, api_origin, account, objective_id, revision)
);
CREATE TABLE IF NOT EXISTS miotsu_objective_receipts (
  installation_id TEXT NOT NULL,
  api_origin TEXT NOT NULL,
  account TEXT NOT NULL,
  objective_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  receipt_id TEXT NOT NULL,
  issue_id INTEGER NOT NULL,
  issue_kind TEXT NOT NULL,
  outcome TEXT NOT NULL,
  payload TEXT,
  submitted_at TEXT NOT NULL,
  PRIMARY KEY (installation_id, api_origin, account, objective_id, revision, receipt_id)
);
CREATE INDEX IF NOT EXISTS idx_miotsu_objective_receipts_issue
  ON miotsu_objective_receipts(installation_id, objective_id, revision, issue_id);
CREATE TABLE IF NOT EXISTS miotsu_objective_issue_bindings (
  installation_id TEXT NOT NULL,
  api_origin TEXT NOT NULL,
  account TEXT NOT NULL,
  objective_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  issue_id INTEGER NOT NULL,
  issue_kind TEXT NOT NULL,
  run_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  repository TEXT NOT NULL,
  base_branch TEXT NOT NULL,
  allowed_paths TEXT NOT NULL DEFAULT '[]',
  depends_on TEXT NOT NULL DEFAULT '[]',
  gate_state TEXT NOT NULL DEFAULT 'pending'
    CHECK(gate_state IN ('pending', 'passed', 'failed')),
  paused INTEGER NOT NULL DEFAULT 0,
  dispatch_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  review_attempts INTEGER NOT NULL DEFAULT 0,
  review_failures INTEGER NOT NULL DEFAULT 0,
  base_sha TEXT,
  conflict_recovery_at TEXT,
  retirement TEXT,
  transition TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (installation_id, api_origin, account, objective_id, revision, issue_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_miotsu_objective_issue_bindings_task
  ON miotsu_objective_issue_bindings(task_id);
CREATE INDEX IF NOT EXISTS idx_miotsu_objective_issue_bindings_run
  ON miotsu_objective_issue_bindings(run_id);
CREATE TABLE IF NOT EXISTS miotsu_objective_execution_controls (
  installation_id TEXT NOT NULL,
  api_origin TEXT NOT NULL,
  account TEXT NOT NULL,
  objective_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  paused INTEGER NOT NULL DEFAULT 0,
  cancelled INTEGER NOT NULL DEFAULT 0,
  pause_reason TEXT,
  cancel_reason TEXT,
  last_action_key TEXT,
  used_action_keys TEXT NOT NULL DEFAULT '[]',
  authorized_scope TEXT,
  outcome TEXT NOT NULL DEFAULT 'running',
  outcome_reason TEXT,
  completed_at TEXT,
  issue_transitions TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (installation_id, api_origin, account, objective_id, revision)
);
CREATE TABLE IF NOT EXISTS miotsu_objective_issue_evidence (
  installation_id TEXT NOT NULL,
  api_origin TEXT NOT NULL,
  account TEXT NOT NULL,
  objective_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  issue_id INTEGER NOT NULL,
  task_id TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'collected'
    CHECK(state IN ('collected', 'verified', 'rejected')),
  payload TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (installation_id, api_origin, account, objective_id, revision, issue_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_miotsu_objective_issue_evidence_task
  ON miotsu_objective_issue_evidence(task_id);
`
