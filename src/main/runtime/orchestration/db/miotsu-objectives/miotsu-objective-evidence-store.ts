import type { OrchestrationDb } from '../orchestration-db'
import type { ObjectiveKey } from './miotsu-objective-issue-binding-store'
import type { MiotsuObjectiveObservedEvidence } from '../../../../../shared/miotsu/miotsu-objective-execution-types'

export type MiotsuObjectiveEvidenceState = 'collected' | 'verified' | 'rejected'

export type MiotsuObjectiveEvidenceRow = Readonly<{
  installationId: string
  objectiveId: string
  revision: number
  issueId: number
  taskId: string
  attempt: number
  state: MiotsuObjectiveEvidenceState
  observedAt: string
  evidence: MiotsuObjectiveObservedEvidence | null
  updatedAt: string
}>

type EvidenceRow = {
  installation_id: string
  api_origin: string
  account: string
  objective_id: string
  revision: number
  issue_id: number
  task_id: string
  attempt: number
  state: string
  payload: string
  observed_at: string
  updated_at: string
}

/** One issue's observed evidence; a retry replaces the previous attempt and keeps the task id. */
export function upsertMiotsuObjectiveIssueEvidence(
  this: OrchestrationDb,
  input: ObjectiveKey &
    Readonly<{
      issueId: number
      taskId: string
      attempt: number
      state: MiotsuObjectiveEvidenceState
      evidence: MiotsuObjectiveObservedEvidence
    }>
): MiotsuObjectiveEvidenceRow {
  const now = new Date().toISOString()
  this.db
    .prepare(
      `INSERT INTO miotsu_objective_issue_evidence (
         installation_id, api_origin, account, objective_id, revision, issue_id, task_id,
         attempt, state, payload, observed_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(installation_id, api_origin, account, objective_id, revision, issue_id)
       DO UPDATE SET
         task_id = excluded.task_id,
         attempt = excluded.attempt,
         state = excluded.state,
         payload = excluded.payload,
         observed_at = excluded.observed_at,
         updated_at = excluded.updated_at`
    )
    .run(
      input.installationId,
      input.apiOrigin,
      input.account,
      input.objectiveId,
      input.revision,
      input.issueId,
      input.taskId,
      input.attempt,
      input.state,
      JSON.stringify(input.evidence),
      input.evidence.observedAt,
      now
    )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the upsert guarantees the row exists.
  return this.getMiotsuObjectiveIssueEvidence(input, input.issueId) as MiotsuObjectiveEvidenceRow
}

export function setMiotsuObjectiveIssueEvidenceState(
  this: OrchestrationDb,
  key: ObjectiveKey,
  issueId: number,
  state: MiotsuObjectiveEvidenceState
): MiotsuObjectiveEvidenceRow | null {
  this.db
    .prepare(
      `UPDATE miotsu_objective_issue_evidence SET state = ?, updated_at = ?
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ? AND issue_id = ?`
    )
    .run(
      state,
      new Date().toISOString(),
      key.installationId,
      key.apiOrigin,
      key.account,
      key.objectiveId,
      key.revision,
      issueId
    )
  return this.getMiotsuObjectiveIssueEvidence(key, issueId)
}

export function getMiotsuObjectiveIssueEvidence(
  this: OrchestrationDb,
  key: ObjectiveKey,
  issueId: number
): MiotsuObjectiveEvidenceRow | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by the fixed query.
  const row = this.db
    .prepare(
      `SELECT * FROM miotsu_objective_issue_evidence
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ? AND issue_id = ?`
    )
    .get(key.installationId, key.apiOrigin, key.account, key.objectiveId, key.revision, issueId) as
    | EvidenceRow
    | undefined
  return row === undefined ? null : exposeEvidence(row)
}

export function listMiotsuObjectiveIssueEvidence(
  this: OrchestrationDb,
  key: ObjectiveKey
): MiotsuObjectiveEvidenceRow[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by the fixed query.
  const rows = this.db
    .prepare(
      `SELECT * FROM miotsu_objective_issue_evidence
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
    ) as EvidenceRow[]
  return rows.map(exposeEvidence)
}

function exposeEvidence(row: EvidenceRow): MiotsuObjectiveEvidenceRow {
  return {
    installationId: row.installation_id,
    objectiveId: row.objective_id,
    revision: row.revision,
    issueId: row.issue_id,
    taskId: row.task_id,
    attempt: row.attempt,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the schema constrains the state values.
    state: row.state as MiotsuObjectiveEvidenceState,
    observedAt: row.observed_at,
    evidence: parseEvidence(row.payload),
    updatedAt: row.updated_at
  }
}

function parseEvidence(payload: string): MiotsuObjectiveObservedEvidence | null {
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Kairo wrote this payload from an observed evidence value.
    const parsed = JSON.parse(payload) as MiotsuObjectiveObservedEvidence
    return parsed !== null && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

export type MiotsuObjectiveEvidenceStoreMethods = {
  upsertMiotsuObjectiveIssueEvidence: typeof upsertMiotsuObjectiveIssueEvidence
  setMiotsuObjectiveIssueEvidenceState: typeof setMiotsuObjectiveIssueEvidenceState
  getMiotsuObjectiveIssueEvidence: typeof getMiotsuObjectiveIssueEvidence
  listMiotsuObjectiveIssueEvidence: typeof listMiotsuObjectiveIssueEvidence
}

export function attachMiotsuObjectiveEvidenceStore(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    upsertMiotsuObjectiveIssueEvidence,
    setMiotsuObjectiveIssueEvidenceState,
    getMiotsuObjectiveIssueEvidence,
    listMiotsuObjectiveIssueEvidence
  })
}
