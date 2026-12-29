import { generateId } from '../generated-id'
import {
  getLatestMiotsuObjectiveRun,
  getMiotsuObjectiveRun,
  type MiotsuObjectiveRunKey,
  getMiotsuObjectiveRunByRunId,
  listActiveMiotsuObjectiveRuns
} from './miotsu-objective-run-reader'
import {
  abandonMiotsuObjectiveClaimIntent,
  acquireMiotsuObjectiveLease,
  beginMiotsuObjectiveClaimIntent,
  commitMiotsuObjectiveClaimIntent,
  getMiotsuObjectiveClaimIntent,
  releaseMiotsuObjectiveLease
} from './miotsu-objective-lease-store'
import type { OrchestrationDb } from '../orchestration-db'
import type {
  MiotsuObjectiveClaimState,
  MiotsuObjectiveExecutionTarget,
  MiotsuObjectiveRunAssociation,
  MiotsuObjectiveRunConnectionState,
  MiotsuObjectiveStatus,
  MiotsuObjectiveStatusReportState
} from '../../../../../shared/miotsu/miotsu-objective-types'

export { MIOTSU_OBJECTIVE_RUNS_SCHEMA_SQL } from './miotsu-objective-schema-sql'
export {
  getMiotsuObjectiveRun,
  getMiotsuObjectiveRunByRunId,
  getLatestMiotsuObjectiveRun,
  listActiveMiotsuObjectiveRuns
} from './miotsu-objective-run-reader'
export type { MiotsuObjectiveRunKey, MiotsuObjectiveRunRow } from './miotsu-objective-run-reader'

export type AdoptMiotsuObjectiveRunInput = MiotsuObjectiveRunKey &
  Readonly<{
    apiOrigin: string
    account: string
    graphVersion: string
    principalId: string
    objectiveVersion: number
    objectiveStatus: MiotsuObjectiveStatus
    executionRef: string
    claimKey: string
    branch: string
    repository: string
    baseBranch: string
    executionTarget: MiotsuObjectiveExecutionTarget
    desiredOutcome: string
    credentialFingerprint: string
  }>

export type MiotsuObjectiveRunPatch = Readonly<{
  graphVersion?: string
  claimId?: string | null
  claimKey?: string
  objectiveVersion?: number
  objectiveStatus?: MiotsuObjectiveStatus
  claimState?: MiotsuObjectiveClaimState | null
  claimVersion?: number | null
  consumerId?: string | null
  credentialFingerprint?: string
  executionOwnerId?: string | null
  started?: boolean
  connectionState?: MiotsuObjectiveRunConnectionState
  lastReportedState?: MiotsuObjectiveStatusReportState | null
  lastStatusKey?: string | null
  lastStatusHash?: string | null
  lastStatusState?: MiotsuObjectiveStatusReportState | null
  lastStatusMessage?: string | null
  lastCompletionKey?: string | null
  lastCompletionReceipts?: string | null
  lastSuccessfulSyncAt?: string | null
  lastError?: string | null
}>

const PATCH_COLUMNS: Readonly<Record<keyof MiotsuObjectiveRunPatch, string>> = {
  graphVersion: 'graph_version',
  claimId: 'claim_id',
  claimKey: 'claim_key',
  objectiveVersion: 'objective_version',
  objectiveStatus: 'objective_status',
  claimState: 'claim_state',
  claimVersion: 'claim_version',
  consumerId: 'consumer_id',
  credentialFingerprint: 'credential_fingerprint',
  executionOwnerId: 'execution_owner_id',
  started: 'started',
  connectionState: 'connection_state',
  lastReportedState: 'last_reported_state',
  lastStatusKey: 'last_status_key',
  lastStatusHash: 'last_status_hash',
  lastStatusState: 'last_status_state',
  lastStatusMessage: 'last_status_message',
  lastCompletionKey: 'last_completion_key',
  lastCompletionReceipts: 'last_completion_receipts',
  lastSuccessfulSyncAt: 'last_successful_sync_at',
  lastError: 'last_error'
}

function assignmentsFor(patch: MiotsuObjectiveRunPatch): {
  assignments: string[]
  values: (string | number | null)[]
} {
  const assignments: string[] = []
  const values: (string | number | null)[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by the fixed query or the value stored by this module.
  for (const [field, column] of Object.entries(PATCH_COLUMNS) as [
    keyof MiotsuObjectiveRunPatch,
    string
  ][]) {
    if (!(field in patch)) {
      continue
    }
    const value = patch[field]
    assignments.push(`${column} = ?`)
    values.push(typeof value === 'boolean' ? (value ? 1 : 0) : (value ?? null))
  }
  return { assignments, values }
}

/**
 * Creates the one Kairo Run for an `(installation, objective, revision)`. A retry adopts the
 * existing row, so a crash mid-intake cannot produce a second Run. REQ-249.
 */
export function adoptMiotsuObjectiveRun(
  this: OrchestrationDb,
  input: AdoptMiotsuObjectiveRunInput
): MiotsuObjectiveRunAssociation {
  const existing = this.getMiotsuObjectiveRun(input)
  if (existing !== null) {
    return existing
  }
  const now = new Date().toISOString()
  this.db.exec('BEGIN IMMEDIATE')
  try {
    const raced = this.getMiotsuObjectiveRun(input)
    if (raced !== null) {
      this.db.exec('COMMIT')
      return raced
    }
    const runId = generateId('run')
    this.runs.insertRunRow(runId, {
      objective: input.desiredOutcome,
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    this.db
      .prepare(
        `INSERT INTO miotsu_objective_runs (
           installation_id, api_origin, account, objective_id, revision, graph_version,
           principal_id, run_id, claim_id, execution_ref, claim_key, branch, repository,
           base_branch, execution_target, objective_version, objective_status, claim_state,
           claim_version, consumer_id, credential_fingerprint, execution_owner_id,
           started, connection_state, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, NULL, 0, 'connected', ?, ?)`
      )
      .run(
        input.installationId,
        input.apiOrigin,
        input.account,
        input.objectiveId,
        input.revision,
        input.graphVersion,
        input.principalId,
        runId,
        input.executionRef,
        input.claimKey,
        input.branch,
        input.repository,
        input.baseBranch,
        input.executionTarget,
        input.objectiveVersion,
        input.objectiveStatus,
        input.credentialFingerprint,
        now,
        now
      )
    this.db.exec('COMMIT')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by the fixed query or the value stored by this module.
    return this.getMiotsuObjectiveRun(input) as MiotsuObjectiveRunAssociation
  } catch (error) {
    this.db.exec('ROLLBACK')
    const raced = this.getMiotsuObjectiveRun(input)
    if (raced !== null) {
      return raced
    }
    throw error
  }
}

export function updateMiotsuObjectiveRun(
  this: OrchestrationDb,
  key: MiotsuObjectiveRunKey,
  patch: MiotsuObjectiveRunPatch
): MiotsuObjectiveRunAssociation | null {
  const { assignments, values } = assignmentsFor(patch)
  if (assignments.length === 0) {
    return this.getMiotsuObjectiveRun(key)
  }
  assignments.push('updated_at = ?')
  values.push(new Date().toISOString())
  this.db
    .prepare(
      `UPDATE miotsu_objective_runs SET ${assignments.join(', ')}
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ?`
    )
    .run(...values, key.installationId, key.apiOrigin, key.account, key.objectiveId, key.revision)
  return this.getMiotsuObjectiveRun(key)
}

/**
 * A historical response may only move the stored claim forward, and only while the local row still
 * carries the claim that response belongs to. REQ-204/REQ-241.
 */
export function updateMiotsuObjectiveRunIfClaim(
  this: OrchestrationDb,
  key: MiotsuObjectiveRunKey,
  expected: Readonly<{ claimId: string | null; claimVersion?: number | null }>,
  patch: MiotsuObjectiveRunPatch
): MiotsuObjectiveRunAssociation | null {
  const { assignments, values } = assignmentsFor(patch)
  if (assignments.length === 0) {
    return this.getMiotsuObjectiveRun(key)
  }
  assignments.push('updated_at = ?')
  values.push(new Date().toISOString())
  this.db
    .prepare(
      `UPDATE miotsu_objective_runs SET ${assignments.join(', ')}
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ?
         AND claim_id IS ?
         AND (claim_version IS NULL OR claim_version <= ?)`
    )
    .run(
      ...values,
      key.installationId,
      key.apiOrigin,
      key.account,
      key.objectiveId,
      key.revision,
      expected.claimId,
      expected.claimVersion ?? null
    )
  return this.getMiotsuObjectiveRun(key)
}

export type MiotsuObjectiveRunStoreMethods = {
  getMiotsuObjectiveRun: typeof getMiotsuObjectiveRun
  getMiotsuObjectiveRunByRunId: typeof getMiotsuObjectiveRunByRunId
  getLatestMiotsuObjectiveRun: typeof getLatestMiotsuObjectiveRun
  adoptMiotsuObjectiveRun: typeof adoptMiotsuObjectiveRun
  updateMiotsuObjectiveRun: typeof updateMiotsuObjectiveRun
  updateMiotsuObjectiveRunIfClaim: typeof updateMiotsuObjectiveRunIfClaim
  getMiotsuObjectiveClaimIntent: typeof getMiotsuObjectiveClaimIntent
  beginMiotsuObjectiveClaimIntent: typeof beginMiotsuObjectiveClaimIntent
  commitMiotsuObjectiveClaimIntent: typeof commitMiotsuObjectiveClaimIntent
  abandonMiotsuObjectiveClaimIntent: typeof abandonMiotsuObjectiveClaimIntent
  acquireMiotsuObjectiveLease: typeof acquireMiotsuObjectiveLease
  releaseMiotsuObjectiveLease: typeof releaseMiotsuObjectiveLease
  listActiveMiotsuObjectiveRuns: typeof listActiveMiotsuObjectiveRuns
}

export function attachMiotsuObjectiveRunStore(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    getMiotsuObjectiveRun,
    getMiotsuObjectiveRunByRunId,
    getLatestMiotsuObjectiveRun,
    adoptMiotsuObjectiveRun,
    updateMiotsuObjectiveRun,
    updateMiotsuObjectiveRunIfClaim,
    getMiotsuObjectiveClaimIntent,
    beginMiotsuObjectiveClaimIntent,
    commitMiotsuObjectiveClaimIntent,
    abandonMiotsuObjectiveClaimIntent,
    acquireMiotsuObjectiveLease,
    releaseMiotsuObjectiveLease,
    listActiveMiotsuObjectiveRuns
  })
}
