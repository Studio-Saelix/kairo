import type { OrchestrationDb } from '../orchestration-db'
import {
  completeMiotsuObjectiveIssueDispatch,
  releaseMiotsuObjectiveIssueDispatch,
  renewMiotsuObjectiveIssueDispatch,
  reserveMiotsuObjectiveIssueDispatch
} from './miotsu-objective-dispatch-reserve'
import type {
  MiotsuObjectiveExecutionGateState,
  MiotsuObjectiveIssueBinding
} from '../../../../../shared/miotsu/miotsu-objective-execution-types'
import type { MiotsuObjectiveIssueKind } from '../../../../../shared/miotsu/miotsu-objective-types'
import {
  readMiotsuObjectiveIssueRetirement,
  readNumberArray,
  readStringArray,
  setMiotsuObjectiveIssueBaseSha,
  setMiotsuObjectiveIssueConflictRecovery,
  setMiotsuObjectiveIssueRetirement,
  setMiotsuObjectiveIssueTransition
} from './miotsu-objective-issue-binding-progress-store'
import { readMiotsuObjectiveIssueTransition } from './miotsu-objective-issue-transition-record'

export type ObjectiveKey = Readonly<{
  installationId: string
  apiOrigin: string
  account: string
  objectiveId: string
  revision: number
}>

export type MiotsuObjectiveIssueBindingInput = ObjectiveKey &
  Readonly<{
    issueId: number
    issueKind: MiotsuObjectiveIssueKind
    runId: string
    taskId: string
    repository: string
    baseBranch: string
    allowedPaths: readonly string[]
    dependsOn: readonly number[]
  }>

type BindingRow = {
  installation_id: string
  api_origin: string
  account: string
  objective_id: string
  revision: number
  issue_id: number
  issue_kind: string
  run_id: string
  task_id: string
  repository: string
  base_branch: string
  allowed_paths: string
  depends_on: string
  gate_state: string
  paused: number
  dispatch_id: string | null
  attempts: number
  review_attempts: number
  review_failures: number
  base_sha: string | null
  conflict_recovery_at: string | null
  retirement: string | null
  transition: string | null
  last_error: string | null
  created_at: string
  updated_at: string
}

export function adoptMiotsuObjectiveIssueBinding(
  this: OrchestrationDb,
  input: MiotsuObjectiveIssueBindingInput
): MiotsuObjectiveIssueBinding {
  const now = new Date().toISOString()
  this.db
    .prepare(
      `INSERT INTO miotsu_objective_issue_bindings (
         installation_id, api_origin, account, objective_id, revision, issue_id, issue_kind,
         run_id, task_id, repository, base_branch, allowed_paths, depends_on, gate_state,
         attempts, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?)
       ON CONFLICT(installation_id, api_origin, account, objective_id, revision, issue_id)
       DO NOTHING`
    )
    .run(
      input.installationId,
      input.apiOrigin,
      input.account,
      input.objectiveId,
      input.revision,
      input.issueId,
      input.issueKind,
      input.runId,
      input.taskId,
      input.repository,
      input.baseBranch,
      JSON.stringify(input.allowedPaths),
      JSON.stringify(input.dependsOn),
      now,
      now
    )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the insert guarantees the row exists.
  return this.getMiotsuObjectiveIssueBinding(input, input.issueId) as MiotsuObjectiveIssueBinding
}

export function getMiotsuObjectiveIssueBinding(
  this: OrchestrationDb,
  key: ObjectiveKey,
  issueId: number
): MiotsuObjectiveIssueBinding | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by the fixed query.
  const row = this.db
    .prepare(
      `SELECT * FROM miotsu_objective_issue_bindings
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ? AND issue_id = ?`
    )
    .get(key.installationId, key.apiOrigin, key.account, key.objectiveId, key.revision, issueId) as
    | BindingRow
    | undefined
  return row === undefined ? null : exposeBinding(row)
}

export function getMiotsuObjectiveIssueBindingByTask(
  this: OrchestrationDb,
  taskId: string
): MiotsuObjectiveIssueBinding | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by the fixed query.
  const row = this.db
    .prepare('SELECT * FROM miotsu_objective_issue_bindings WHERE task_id = ?')
    .get(taskId) as BindingRow | undefined
  return row === undefined ? null : exposeBinding(row)
}

export function listMiotsuObjectiveIssueBindings(
  this: OrchestrationDb,
  key: ObjectiveKey
): MiotsuObjectiveIssueBinding[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns rows selected by the fixed query.
  const rows = this.db
    .prepare(
      `SELECT * FROM miotsu_objective_issue_bindings
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ?
       ORDER BY issue_id`
    )
    .all(
      key.installationId,
      key.apiOrigin,
      key.account,
      key.objectiveId,
      key.revision
    ) as BindingRow[]
  return rows.map(exposeBinding)
}

export function setMiotsuObjectiveIssueGate(
  this: OrchestrationDb,
  key: ObjectiveKey,
  issueId: number,
  state: MiotsuObjectiveExecutionGateState,
  error?: string
): MiotsuObjectiveIssueBinding | null {
  this.db
    .prepare(
      `UPDATE miotsu_objective_issue_bindings
       SET gate_state = ?, paused = 0, last_error = ?, updated_at = ?
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ? AND issue_id = ?`
    )
    .run(
      state,
      error ?? null,
      new Date().toISOString(),
      key.installationId,
      key.apiOrigin,
      key.account,
      key.objectiveId,
      key.revision,
      issueId
    )
  return this.getMiotsuObjectiveIssueBinding(key, issueId)
}

/** Records the Dispatch that actually launched this Task, so a restart resumes it. */
export function setMiotsuObjectiveIssueDispatch(
  this: OrchestrationDb,
  key: ObjectiveKey,
  issueId: number,
  dispatchId: string | null,
  error?: string
): MiotsuObjectiveIssueBinding | null {
  this.db
    .prepare(
      `UPDATE miotsu_objective_issue_bindings
       SET dispatch_id = ?, last_error = ?, updated_at = ?
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ? AND issue_id = ?`
    )
    .run(
      dispatchId,
      error ?? null,
      new Date().toISOString(),
      key.installationId,
      key.apiOrigin,
      key.account,
      key.objectiveId,
      key.revision,
      issueId
    )
  return this.getMiotsuObjectiveIssueBinding(key, issueId)
}

/** Pauses one issue's work without pausing independent branches. */
export function setMiotsuObjectiveIssuePaused(
  this: OrchestrationDb,
  key: ObjectiveKey,
  issueId: number,
  paused: boolean,
  reason?: string
): MiotsuObjectiveIssueBinding | null {
  this.db
    .prepare(
      `UPDATE miotsu_objective_issue_bindings
       SET paused = ?, last_error = ?, updated_at = ?
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ? AND issue_id = ?`
    )
    .run(
      paused ? 1 : 0,
      reason ?? null,
      new Date().toISOString(),
      key.installationId,
      key.apiOrigin,
      key.account,
      key.objectiveId,
      key.revision,
      issueId
    )
  return this.getMiotsuObjectiveIssueBinding(key, issueId)
}

function exposeBinding(row: BindingRow): MiotsuObjectiveIssueBinding {
  return {
    installationId: row.installation_id,
    apiOrigin: row.api_origin,
    account: row.account,
    objectiveId: row.objective_id,
    revision: row.revision,
    issueId: row.issue_id,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the value was written by this module from an issue kind.
    issueKind: row.issue_kind as MiotsuObjectiveIssueKind,
    runId: row.run_id,
    taskId: row.task_id,
    repository: row.repository,
    baseBranch: row.base_branch,
    allowedPaths: readStringArray(row.allowed_paths),
    dependsOn: readNumberArray(row.depends_on),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the schema constrains the value to the gate states.
    gateState: row.gate_state as MiotsuObjectiveExecutionGateState,
    paused: row.paused !== 0,
    dispatchId: row.dispatch_id,
    attempts: row.attempts,
    reviewAttempts: row.review_attempts,
    reviewFailures: row.review_failures,
    baseSha: row.base_sha ?? null,
    conflictRecoveryAt: row.conflict_recovery_at ?? null,
    retirement: readMiotsuObjectiveIssueRetirement(row.retirement),
    transition: readMiotsuObjectiveIssueTransition(row.transition),
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

export type MiotsuObjectiveIssueBindingStoreMethods = {
  adoptMiotsuObjectiveIssueBinding: typeof adoptMiotsuObjectiveIssueBinding
  getMiotsuObjectiveIssueBinding: typeof getMiotsuObjectiveIssueBinding
  getMiotsuObjectiveIssueBindingByTask: typeof getMiotsuObjectiveIssueBindingByTask
  listMiotsuObjectiveIssueBindings: typeof listMiotsuObjectiveIssueBindings
  setMiotsuObjectiveIssueGate: typeof setMiotsuObjectiveIssueGate
  setMiotsuObjectiveIssueTransition: typeof setMiotsuObjectiveIssueTransition
  setMiotsuObjectiveIssueDispatch: typeof setMiotsuObjectiveIssueDispatch
  reserveMiotsuObjectiveIssueDispatch: typeof reserveMiotsuObjectiveIssueDispatch
  renewMiotsuObjectiveIssueDispatch: typeof renewMiotsuObjectiveIssueDispatch
  completeMiotsuObjectiveIssueDispatch: typeof completeMiotsuObjectiveIssueDispatch
  releaseMiotsuObjectiveIssueDispatch: typeof releaseMiotsuObjectiveIssueDispatch
  setMiotsuObjectiveIssueBaseSha: typeof setMiotsuObjectiveIssueBaseSha
  setMiotsuObjectiveIssueConflictRecovery: typeof setMiotsuObjectiveIssueConflictRecovery
  setMiotsuObjectiveIssueRetirement: typeof setMiotsuObjectiveIssueRetirement
  setMiotsuObjectiveIssuePaused: typeof setMiotsuObjectiveIssuePaused
}

export function attachMiotsuObjectiveIssueBindingStore(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    adoptMiotsuObjectiveIssueBinding,
    getMiotsuObjectiveIssueBinding,
    getMiotsuObjectiveIssueBindingByTask,
    listMiotsuObjectiveIssueBindings,
    setMiotsuObjectiveIssueGate,
    setMiotsuObjectiveIssueTransition,
    setMiotsuObjectiveIssueDispatch,
    reserveMiotsuObjectiveIssueDispatch,
    renewMiotsuObjectiveIssueDispatch,
    completeMiotsuObjectiveIssueDispatch,
    releaseMiotsuObjectiveIssueDispatch,
    setMiotsuObjectiveIssueBaseSha,
    setMiotsuObjectiveIssueConflictRecovery,
    setMiotsuObjectiveIssueRetirement,
    setMiotsuObjectiveIssuePaused
  })
}
