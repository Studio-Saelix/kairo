import type { OrchestrationDb } from '../orchestration-db'
import { createCoreTablesSql } from './create-core-tables-sql'
import { createGraphTablesSql } from './create-graph-tables-sql'
import { DERIVED_DELIVERY_SCHEMA_SQL } from './migrate-v41'
import { REMOVED_WORK_SCHEMA_SQL } from '../reset/removed-orchestration-work-store'
import { BOT_REQUEST_SCHEMA_SQL } from '../bot-requests/bot-request-store'
import { BOT_REQUEST_OUTCOME_SCHEMA_SQL } from '../bot-requests/bot-request-outcomes'
import { BOT_REQUEST_PENDING_NOTICE_SCHEMA_SQL } from '../bot-requests/bot-request-pending-notices-schema'
import { BOT_CONVERSATION_ACTS_FOR_SCHEMA_SQL } from '../bot-requests/bot-conversation-acts-for-store'
import { BOT_RUN_RESEND_SCHEMA_SQL } from '../bot-requests/bot-run-resend-store'
import { MAIL_WAKE_ATTEMPT_SCHEMA_SQL } from '../messages/mail-wake-attempt-store'
import { REMOTE_OWNED_SCHEMA_SQL } from '../remote-owned/remote-owned-schema-sql'
import { PEER_RUN_SCHEMA_SQL } from '../peer-runs/peer-run-queue-sql'
import { WORKER_PRESENCE_SCHEMA_SQL } from '../worker-presence/worker-presence-store'
import { PAIRED_SERVER_ASKS_SCHEMA_SQL } from '../federation/paired-server-asks-store'
import { WORKER_BOUND_TERMINAL_SCHEMA_SQL } from '../worker-terminal/worker-bound-terminals'
import { MIOTSU_OBJECTIVE_RUNS_SCHEMA_SQL } from '../miotsu-objectives/miotsu-objective-runs-store'

export function createTables(this: OrchestrationDb): void {
  this.db.exec(
    `${createCoreTablesSql()}\n${createGraphTablesSql()}\n${REMOVED_WORK_SCHEMA_SQL}\n${BOT_REQUEST_SCHEMA_SQL}\n${BOT_REQUEST_OUTCOME_SCHEMA_SQL}\n${BOT_REQUEST_PENDING_NOTICE_SCHEMA_SQL}\n${BOT_CONVERSATION_ACTS_FOR_SCHEMA_SQL}\n${BOT_RUN_RESEND_SCHEMA_SQL}\n${MAIL_WAKE_ATTEMPT_SCHEMA_SQL}\n${REMOTE_OWNED_SCHEMA_SQL}\n${PEER_RUN_SCHEMA_SQL}\n${WORKER_PRESENCE_SCHEMA_SQL}\n${PAIRED_SERVER_ASKS_SCHEMA_SQL}\n${WORKER_BOUND_TERMINAL_SCHEMA_SQL}\n${MIOTSU_OBJECTIVE_RUNS_SCHEMA_SQL}`
  )
  // An unreleased build made the execution-ref index unconditional; abandoned intents no longer block.
  this.db.exec(`
    DROP INDEX IF EXISTS idx_miotsu_objective_claim_intents_ref;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_miotsu_objective_claim_intents_ref
      ON miotsu_objective_claim_intents(installation_id, execution_ref)
      WHERE state <> 'abandoned';
  `)
  // Add columns that an unreleased build of the Miotsu objective slice did not create.
  for (const [column, ddl] of [
    ['repository', "TEXT NOT NULL DEFAULT ''"],
    ['base_branch', "TEXT NOT NULL DEFAULT ''"],
    ['claim_version', 'INTEGER'],
    ['consumer_id', 'TEXT'],
    ['credential_fingerprint', "TEXT NOT NULL DEFAULT ''"],
    ['last_completion_key', 'TEXT'],
    ['last_completion_receipts', 'TEXT']
  ] as const) {
    if (!this.hasColumn('miotsu_objective_runs', column)) {
      this.db.exec(`ALTER TABLE miotsu_objective_runs ADD COLUMN ${column} ${ddl}`)
    }
  }
  if (!this.hasColumn('miotsu_objective_receipts', 'payload')) {
    this.db.exec('ALTER TABLE miotsu_objective_receipts ADD COLUMN payload TEXT')
  }
  if (!this.hasColumn('miotsu_objective_execution_controls', 'authorized_scope')) {
    this.db.exec('ALTER TABLE miotsu_objective_execution_controls ADD COLUMN authorized_scope TEXT')
  }
  for (const [column, ddl] of [
    ['outcome', "TEXT NOT NULL DEFAULT 'running'"],
    ['outcome_reason', 'TEXT'],
    ['completed_at', 'TEXT'],
    ['issue_transitions', "TEXT NOT NULL DEFAULT '[]'"]
  ] as const) {
    if (!this.hasColumn('miotsu_objective_execution_controls', column)) {
      this.db.exec(`ALTER TABLE miotsu_objective_execution_controls ADD COLUMN ${column} ${ddl}`)
    }
  }
  if (!this.hasColumn('miotsu_objective_issue_bindings', 'paused')) {
    this.db.exec(
      'ALTER TABLE miotsu_objective_issue_bindings ADD COLUMN paused INTEGER NOT NULL DEFAULT 0'
    )
  }
  if (!this.hasColumn('miotsu_objective_issue_bindings', 'dispatch_id')) {
    this.db.exec('ALTER TABLE miotsu_objective_issue_bindings ADD COLUMN dispatch_id TEXT')
  }
  if (!this.hasColumn('miotsu_objective_issue_bindings', 'review_attempts')) {
    this.db.exec(
      'ALTER TABLE miotsu_objective_issue_bindings ADD COLUMN review_attempts INTEGER NOT NULL DEFAULT 0'
    )
  }
  if (!this.hasColumn('miotsu_objective_issue_bindings', 'review_failures')) {
    this.db.exec(
      'ALTER TABLE miotsu_objective_issue_bindings ADD COLUMN review_failures INTEGER NOT NULL DEFAULT 0'
    )
  }
  // Unreleased builds saved each send's fence as NOT NULL; nothing reads it, and new rows carry none.
  if (this.hasColumn('structured_mail_sends', 'fence')) {
    this.db.exec('ALTER TABLE structured_mail_sends DROP COLUMN fence')
  }
  // Unreleased builds of remote-owned workers kept an orphan-lookup fence on placements and had no settled-here mark.
  for (const column of ['reserved_by_runtime', 'outcome_unknown']) {
    if (this.hasColumn('remote_placements', column)) {
      this.db.exec(`ALTER TABLE remote_placements DROP COLUMN ${column}`)
    }
  }
  if (!this.hasColumn('bot_conversation_acts_for', 'list_holder')) {
    this.db.exec('ALTER TABLE bot_conversation_acts_for ADD COLUMN list_holder TEXT')
  }
  this.db.exec(
    'CREATE INDEX IF NOT EXISTS idx_bot_conversation_acts_for_list_holder ON bot_conversation_acts_for(list_holder) WHERE list_holder IS NOT NULL'
  )
  if (!this.hasColumn('bot_request_outcomes', 'ended_at')) {
    this.db.exec('ALTER TABLE bot_request_outcomes ADD COLUMN ended_at TEXT')
  }
  if (!this.hasColumn('remote_run_links', 'server_name')) {
    this.db.exec('ALTER TABLE remote_run_links ADD COLUMN server_name TEXT')
  }
  if (!this.hasColumn('remote_placements', 'never_sent_at')) {
    this.db.exec('ALTER TABLE remote_placements ADD COLUMN never_sent_at TEXT')
  }
  if (!this.hasColumn('remote_placements', 'send_attempt')) {
    this.db.exec('ALTER TABLE remote_placements ADD COLUMN send_attempt INTEGER NOT NULL DEFAULT 1')
  }
  if (!this.hasColumn('remote_dispatches', 'task_settled_here')) {
    this.db.exec(
      'ALTER TABLE remote_dispatches ADD COLUMN task_settled_here INTEGER NOT NULL DEFAULT 0'
    )
  }
  for (const [table, column] of [
    ['remote_placements', 'creator_orca_session_id'],
    ['remote_placements', 'creator_pane_key'],
    ['remote_dispatches', 'creator_orca_session_id'],
    ['remote_dispatches', 'creator_pane_key'],
    ['remote_placements', 'creator_handle'],
    ['remote_placements', 'creator_turn_source'],
    ['remote_dispatches', 'creator_handle'],
    ['remote_dispatches', 'creator_turn_source'],
    ['remote_dispatches', 'worktree_id'],
    ['remote_dispatches', 'progress_note'],
    ['remote_dispatches', 'progress_updated_at']
  ] as const) {
    if (!this.hasColumn(table, column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`)
    }
  }
  for (const [table, column] of [
    ['remote_placements', 'asker_unproven'],
    ['remote_dispatches', 'asker_proven']
  ] as const) {
    if (!this.hasColumn(table, column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 0`)
    }
  }
  // After the columns exist: a chat's tree finds its remote Dispatches as it finds its local ones.
  this.db.exec(`
    CREATE INDEX IF NOT EXISTS idx_remote_dispatches_creator_session
      ON remote_dispatches(creator_orca_session_id);
    CREATE INDEX IF NOT EXISTS idx_remote_dispatches_creator_pane
      ON remote_dispatches(creator_pane_key);
  `)
  this.createMailboxDeliveryIndexesIfPossible()
  this.db.exec(DERIVED_DELIVERY_SCHEMA_SQL)
}

export type CreateTablesMethods = {
  createTables: typeof createTables
}

export function attachCreateTables(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    createTables
  })
}
