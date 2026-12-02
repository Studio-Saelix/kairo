import { generateId } from '../generated-id'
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

export type MiotsuObjectiveRunRow = {
  installation_id: string
  api_origin: string
  account: string
  objective_id: string
  revision: number
  graph_version: string
  principal_id: string
  run_id: string
  claim_id: string | null
  execution_ref: string
  claim_key: string
  branch: string
  execution_target: string
  objective_version: number
  objective_status: string
  claim_state: string | null
  started: number
  connection_state: string
  last_reported_state: string | null
  last_status_key: string | null
  last_status_hash: string | null
  last_successful_sync_at: string | null
  last_error: string | null
  created_at: string
  updated_at: string
}

export type MiotsuObjectiveRunKey = Readonly<{
  installationId: string
  objectiveId: string
  revision: number
}>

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
    executionTarget: MiotsuObjectiveExecutionTarget
    desiredOutcome: string
  }>

export type MiotsuObjectiveRunPatch = Readonly<{
  graphVersion?: string
  claimId?: string | null
  claimKey?: string
  objectiveVersion?: number
  objectiveStatus?: MiotsuObjectiveStatus
  claimState?: MiotsuObjectiveClaimState | null
  started?: boolean
  connectionState?: MiotsuObjectiveRunConnectionState
  lastReportedState?: MiotsuObjectiveStatusReportState | null
  lastStatusKey?: string | null
  lastStatusHash?: string | null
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
  started: 'started',
  connectionState: 'connection_state',
  lastReportedState: 'last_reported_state',
  lastStatusKey: 'last_status_key',
  lastStatusHash: 'last_status_hash',
  lastSuccessfulSyncAt: 'last_successful_sync_at',
  lastError: 'last_error'
}

export function getMiotsuObjectiveRun(
  this: OrchestrationDb,
  key: MiotsuObjectiveRunKey
): MiotsuObjectiveRunAssociation | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by the fixed query or the value stored by this module.
  const row = this.db
    .prepare(
      `SELECT * FROM miotsu_objective_runs
       WHERE installation_id = ? AND objective_id = ? AND revision = ?`
    )
    .get(key.installationId, key.objectiveId, key.revision) as MiotsuObjectiveRunRow | undefined
  return row === undefined ? null : exposeMiotsuObjectiveRun(row)
}

export function getLatestMiotsuObjectiveRun(
  this: OrchestrationDb,
  installationId: string,
  objectiveId: string
): MiotsuObjectiveRunAssociation | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by the fixed query or the value stored by this module.
  const row = this.db
    .prepare(
      `SELECT * FROM miotsu_objective_runs
       WHERE installation_id = ? AND objective_id = ?
       ORDER BY revision DESC LIMIT 1`
    )
    .get(installationId, objectiveId) as MiotsuObjectiveRunRow | undefined
  return row === undefined ? null : exposeMiotsuObjectiveRun(row)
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
    this.insertRunRow(runId, {
      objective: input.desiredOutcome,
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    this.db
      .prepare(
        `INSERT INTO miotsu_objective_runs (
           installation_id, api_origin, account, objective_id, revision, graph_version,
           principal_id, run_id, claim_id, execution_ref, claim_key, branch,
           execution_target, objective_version, objective_status, claim_state, started,
           connection_state, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, NULL, 0, 'connected', ?, ?)`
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
        input.executionTarget,
        input.objectiveVersion,
        input.objectiveStatus,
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
  if (assignments.length === 0) {
    return this.getMiotsuObjectiveRun(key)
  }
  assignments.push('updated_at = ?')
  values.push(new Date().toISOString())
  this.db
    .prepare(
      `UPDATE miotsu_objective_runs SET ${assignments.join(', ')}
       WHERE installation_id = ? AND objective_id = ? AND revision = ?`
    )
    .run(...values, key.installationId, key.objectiveId, key.revision)
  return this.getMiotsuObjectiveRun(key)
}

/** Runs whose claim may still be live. Retired rows are never written again. */
export function listActiveMiotsuObjectiveRuns(
  this: OrchestrationDb
): MiotsuObjectiveRunAssociation[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the rows selected by the fixed query.
  const rows = this.db
    .prepare(
      `SELECT * FROM miotsu_objective_runs
       WHERE connection_state <> 'retired'
       ORDER BY updated_at DESC`
    )
    .all() as MiotsuObjectiveRunRow[]
  return rows.map(exposeMiotsuObjectiveRun)
}

export function exposeMiotsuObjectiveRun(
  row: MiotsuObjectiveRunRow
): MiotsuObjectiveRunAssociation {
  return {
    installationId: row.installation_id,
    apiOrigin: row.api_origin,
    account: row.account,
    objectiveId: row.objective_id,
    revision: row.revision,
    graphVersion: row.graph_version,
    principalId: row.principal_id,
    runId: row.run_id,
    claimId: row.claim_id,
    executionRef: row.execution_ref,
    claimKey: row.claim_key,
    branch: row.branch,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by the fixed query or the value stored by this module.
    executionTarget: row.execution_target as MiotsuObjectiveExecutionTarget,
    objectiveVersion: row.objective_version,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by the fixed query or the value stored by this module.
    objectiveStatus: row.objective_status as MiotsuObjectiveStatus,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by the fixed query or the value stored by this module.
    claimState: row.claim_state as MiotsuObjectiveClaimState | null,
    started: row.started !== 0,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by the fixed query or the value stored by this module.
    connectionState: row.connection_state as MiotsuObjectiveRunConnectionState,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by the fixed query or the value stored by this module.
    lastReportedState: row.last_reported_state as MiotsuObjectiveStatusReportState | null,
    lastStatusKey: row.last_status_key,
    lastStatusHash: row.last_status_hash,
    lastSuccessfulSyncAt: row.last_successful_sync_at,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

export type MiotsuObjectiveRunStoreMethods = {
  getMiotsuObjectiveRun: typeof getMiotsuObjectiveRun
  getLatestMiotsuObjectiveRun: typeof getLatestMiotsuObjectiveRun
  adoptMiotsuObjectiveRun: typeof adoptMiotsuObjectiveRun
  updateMiotsuObjectiveRun: typeof updateMiotsuObjectiveRun
  listActiveMiotsuObjectiveRuns: typeof listActiveMiotsuObjectiveRuns
}

export function attachMiotsuObjectiveRunStore(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    getMiotsuObjectiveRun,
    getLatestMiotsuObjectiveRun,
    adoptMiotsuObjectiveRun,
    updateMiotsuObjectiveRun,
    listActiveMiotsuObjectiveRuns
  })
}
