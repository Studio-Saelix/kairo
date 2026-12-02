import type { OrchestrationDb } from '../orchestration-db'
import type {
  MiotsuObjectiveExecutionControl,
  MiotsuObjectiveExecutionOutcome,
  MiotsuObjectiveExecutionSnapshot,
  MiotsuObjectiveIssueTransition
} from '../../../../../shared/miotsu/miotsu-objective-execution-types'
import type { ObjectiveKey } from './miotsu-objective-issue-binding-store'

type ControlRow = {
  installation_id: string
  api_origin: string
  account: string
  objective_id: string
  revision: number
  paused: number
  cancelled: number
  pause_reason: string | null
  cancel_reason: string | null
  last_action_key: string | null
  authorized_scope: string | null
  outcome: string
  outcome_reason: string | null
  completed_at: string | null
  issue_transitions: string
  created_at: string
  updated_at: string
}

/** Creates the durable issue-to-Task mapping; an existing row is adopted unchanged. */
export function getMiotsuObjectiveExecutionControl(
  this: OrchestrationDb,
  key: ObjectiveKey
): MiotsuObjectiveExecutionControl | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by the fixed query.
  const row = this.db
    .prepare(
      `SELECT * FROM miotsu_objective_execution_controls
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ?`
    )
    .get(key.installationId, key.apiOrigin, key.account, key.objectiveId, key.revision) as
    | ControlRow
    | undefined
  return row === undefined ? null : exposeControl(row)
}

/** Creates the control row once; repeated starts adopt it without writing. */
export function adoptMiotsuObjectiveExecutionControl(
  this: OrchestrationDb,
  key: ObjectiveKey
): MiotsuObjectiveExecutionControl {
  const now = new Date().toISOString()
  this.db
    .prepare(
      `INSERT INTO miotsu_objective_execution_controls (
         installation_id, api_origin, account, objective_id, revision, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(installation_id, api_origin, account, objective_id, revision) DO NOTHING`
    )
    .run(key.installationId, key.apiOrigin, key.account, key.objectiveId, key.revision, now, now)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the insert guarantees the row exists.
  return this.getMiotsuObjectiveExecutionControl(key) as MiotsuObjectiveExecutionControl
}

export function updateMiotsuObjectiveExecutionControl(
  this: OrchestrationDb,
  key: ObjectiveKey,
  patch: Readonly<{
    paused?: boolean
    cancelled?: boolean
    pauseReason?: string | null
    cancelReason?: string | null
    lastActionKey?: string | null
    authorizedScope?: string | null
    outcome?: MiotsuObjectiveExecutionOutcome
    outcomeReason?: string | null
    completedAt?: string | null
    issueTransitions?: readonly MiotsuObjectiveIssueTransition[]
  }>
): MiotsuObjectiveExecutionControl {
  this.adoptMiotsuObjectiveExecutionControl(key)
  const assignments: string[] = []
  const values: (string | number | null)[] = []
  if (patch.paused !== undefined) {
    assignments.push('paused = ?')
    values.push(patch.paused ? 1 : 0)
  }
  if (patch.cancelled !== undefined) {
    assignments.push('cancelled = ?')
    values.push(patch.cancelled ? 1 : 0)
  }
  if (patch.pauseReason !== undefined) {
    assignments.push('pause_reason = ?')
    values.push(patch.pauseReason)
  }
  if (patch.cancelReason !== undefined) {
    assignments.push('cancel_reason = ?')
    values.push(patch.cancelReason)
  }
  if (patch.lastActionKey !== undefined) {
    assignments.push('last_action_key = ?')
    values.push(patch.lastActionKey)
  }
  if (patch.authorizedScope !== undefined) {
    assignments.push('authorized_scope = ?')
    values.push(patch.authorizedScope)
  }
  if (patch.outcome !== undefined) {
    assignments.push('outcome = ?')
    values.push(patch.outcome)
  }
  if (patch.outcomeReason !== undefined) {
    assignments.push('outcome_reason = ?')
    values.push(patch.outcomeReason)
  }
  if (patch.completedAt !== undefined) {
    assignments.push('completed_at = ?')
    values.push(patch.completedAt)
  }
  if (patch.issueTransitions !== undefined) {
    assignments.push('issue_transitions = ?')
    values.push(JSON.stringify(patch.issueTransitions))
  }
  if (assignments.length > 0) {
    this.db
      .prepare(
        `UPDATE miotsu_objective_execution_controls SET ${assignments.join(', ')}, updated_at = ?
         WHERE installation_id = ? AND api_origin = ? AND account = ?
           AND objective_id = ? AND revision = ?`
      )
      .run(
        ...values,
        new Date().toISOString(),
        key.installationId,
        key.apiOrigin,
        key.account,
        key.objectiveId,
        key.revision
      )
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the row was adopted above.
  return this.getMiotsuObjectiveExecutionControl(key) as MiotsuObjectiveExecutionControl
}

export function getMiotsuObjectiveExecutionSnapshot(
  this: OrchestrationDb,
  key: ObjectiveKey & Readonly<{ runId: string; graphVersion: string }>
): MiotsuObjectiveExecutionSnapshot {
  const control =
    this.getMiotsuObjectiveExecutionControl(key) ?? this.adoptMiotsuObjectiveExecutionControl(key)
  return {
    association: {
      installationId: key.installationId,
      objectiveId: key.objectiveId,
      revision: key.revision,
      graphVersion: key.graphVersion,
      runId: key.runId
    },
    control,
    bindings: this.listMiotsuObjectiveIssueBindings(key)
  }
}

function exposeControl(row: ControlRow): MiotsuObjectiveExecutionControl {
  return {
    installationId: row.installation_id,
    objectiveId: row.objective_id,
    revision: row.revision,
    paused: row.paused !== 0,
    cancelled: row.cancelled !== 0,
    pauseReason: row.pause_reason,
    cancelReason: row.cancel_reason,
    lastActionKey: row.last_action_key,
    authorizedScope: row.authorized_scope,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this module writes the outcome values.
    outcome: row.outcome as MiotsuObjectiveExecutionOutcome,
    outcomeReason: row.outcome_reason,
    completedAt: row.completed_at,
    issueTransitions: parseIssueTransitions(row.issue_transitions),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

function parseIssueTransitions(value: string): readonly MiotsuObjectiveIssueTransition[] {
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.filter(isIssueTransition) : []
  } catch {
    return []
  }
}

function isIssueTransition(entry: unknown): entry is MiotsuObjectiveIssueTransition {
  return (
    typeof entry === 'object' &&
    entry !== null &&
    'issueId' in entry &&
    typeof entry.issueId === 'number' &&
    'toStateId' in entry &&
    typeof entry.toStateId === 'string' &&
    'stateId' in entry &&
    typeof entry.stateId === 'string' &&
    'transitionedAt' in entry &&
    typeof entry.transitionedAt === 'string'
  )
}

export type MiotsuObjectiveExecutionControlStoreMethods = {
  getMiotsuObjectiveExecutionControl: typeof getMiotsuObjectiveExecutionControl
  adoptMiotsuObjectiveExecutionControl: typeof adoptMiotsuObjectiveExecutionControl
  updateMiotsuObjectiveExecutionControl: typeof updateMiotsuObjectiveExecutionControl
  getMiotsuObjectiveExecutionSnapshot: typeof getMiotsuObjectiveExecutionSnapshot
}

export function attachMiotsuObjectiveExecutionControlStore(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    getMiotsuObjectiveExecutionControl,
    adoptMiotsuObjectiveExecutionControl,
    updateMiotsuObjectiveExecutionControl,
    getMiotsuObjectiveExecutionSnapshot
  })
}
