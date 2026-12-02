import type { OrchestrationDb } from '../orchestration-db'
import type {
  MiotsuObjectiveClaimState,
  MiotsuObjectiveExecutionTarget,
  MiotsuObjectiveRunAssociation,
  MiotsuObjectiveRunConnectionState,
  MiotsuObjectiveStatus,
  MiotsuObjectiveStatusReportState
} from '../../../../../shared/miotsu/miotsu-objective-types'

export type MiotsuObjectiveRunKey = Readonly<{
  installationId: string
  apiOrigin: string
  account: string
  objectiveId: string
  revision: number
}>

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
  repository: string
  base_branch: string
  execution_target: string
  objective_version: number
  objective_status: string
  claim_state: string | null
  claim_version: number | null
  consumer_id: string | null
  credential_fingerprint: string
  execution_owner_id: string | null
  started: number
  connection_state: string
  last_reported_state: string | null
  last_status_key: string | null
  last_status_hash: string | null
  last_status_state: string | null
  last_status_message: string | null
  last_completion_key: string | null
  last_completion_receipts: string | null
  last_successful_sync_at: string | null
  last_error: string | null
  created_at: string
  updated_at: string
}

export function getMiotsuObjectiveRun(
  this: OrchestrationDb,
  key: MiotsuObjectiveRunKey
): MiotsuObjectiveRunAssociation | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by the fixed query or the value stored by this module.
  const row = this.db
    .prepare(
      `SELECT * FROM miotsu_objective_runs
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ?`
    )
    .get(key.installationId, key.apiOrigin, key.account, key.objectiveId, key.revision) as
    | MiotsuObjectiveRunRow
    | undefined
  return row === undefined ? null : exposeMiotsuObjectiveRun(row)
}

export function getMiotsuObjectiveRunByRunId(
  this: OrchestrationDb,
  runId: string
): MiotsuObjectiveRunAssociation | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by the fixed query or the value stored by this module.
  const row = this.db.prepare(`SELECT * FROM miotsu_objective_runs WHERE run_id = ?`).get(runId) as
    | MiotsuObjectiveRunRow
    | undefined
  return row === undefined ? null : exposeMiotsuObjectiveRun(row)
}

export function getLatestMiotsuObjectiveRun(
  this: OrchestrationDb,
  installationId: string,
  apiOrigin: string,
  account: string,
  objectiveId: string
): MiotsuObjectiveRunAssociation | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by the fixed query or the value stored by this module.
  const row = this.db
    .prepare(
      `SELECT * FROM miotsu_objective_runs
       WHERE installation_id = ? AND api_origin = ? AND account = ? AND objective_id = ?
       ORDER BY revision DESC LIMIT 1`
    )
    .get(installationId, apiOrigin, account, objectiveId) as MiotsuObjectiveRunRow | undefined
  return row === undefined ? null : exposeMiotsuObjectiveRun(row)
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
    repository: row.repository,
    baseBranch: row.base_branch,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by the fixed query or the value stored by this module.
    executionTarget: row.execution_target as MiotsuObjectiveExecutionTarget,
    objectiveVersion: row.objective_version,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by the fixed query or the value stored by this module.
    objectiveStatus: row.objective_status as MiotsuObjectiveStatus,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by the fixed query or the value stored by this module.
    claimState: row.claim_state as MiotsuObjectiveClaimState | null,
    claimVersion: row.claim_version,
    consumerId: row.consumer_id,
    credentialFingerprint: row.credential_fingerprint,
    executionOwnerId:
      row.execution_owner_id === null || row.execution_owner_id === ''
        ? null
        : row.execution_owner_id,
    started: row.started !== 0,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by the fixed query or the value stored by this module.
    connectionState: row.connection_state as MiotsuObjectiveRunConnectionState,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by the fixed query or the value stored by this module.
    lastReportedState: row.last_reported_state as MiotsuObjectiveStatusReportState | null,
    lastStatusKey: row.last_status_key,
    lastStatusHash: row.last_status_hash,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this module writes the state values.
    lastStatusState: row.last_status_state as MiotsuObjectiveStatusReportState | null,
    lastStatusMessage: row.last_status_message,
    lastCompletionKey: row.last_completion_key,
    lastCompletionReceipts: row.last_completion_receipts,
    lastSuccessfulSyncAt: row.last_successful_sync_at,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}
