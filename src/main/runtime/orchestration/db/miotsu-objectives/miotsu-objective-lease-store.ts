import type { OrchestrationDb } from '../orchestration-db'
export {
  acquireMiotsuObjectiveLease,
  releaseMiotsuObjectiveLease
} from './miotsu-objective-lease-operation'
export type { MiotsuObjectiveLeaseInput } from './miotsu-objective-lease-operation'
import type {
  MiotsuObjectiveClaimIntent,
  MiotsuObjectiveExecutionTarget
} from '../../../../../shared/miotsu/miotsu-objective-types'

type ClaimIntentKey = Readonly<{
  installationId: string
  apiOrigin: string
  account: string
  objectiveId: string
  revision: number
  graphVersion: string
}>

export type BeginMiotsuObjectiveClaimIntentInput = ClaimIntentKey &
  Readonly<{
    executionRef: string
    claimKey: string
    branch: string
    repository: string
    baseBranch: string
    executionTarget: MiotsuObjectiveExecutionTarget
    credentialFingerprint: string
  }>

export class MiotsuClaimIntentCredentialError extends Error {}

export function getMiotsuObjectiveClaimIntent(
  this: OrchestrationDb,
  key: ClaimIntentKey
): MiotsuObjectiveClaimIntent | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by the fixed query or the value stored by this module.
  const row = this.db
    .prepare(
      `SELECT * FROM miotsu_objective_claim_intents
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ? AND graph_version = ?`
    )
    .get(
      key.installationId,
      key.apiOrigin,
      key.account,
      key.objectiveId,
      key.revision,
      key.graphVersion
    ) as MiotsuObjectiveClaimIntentRow | undefined
  return row === undefined ? null : exposeClaimIntent(row)
}

/**
 * Persists the intent before the claim request. The same logical claim keeps its execution
 * reference and key across an ambiguous retry; a different logical claim replaces it.
 */
export function beginMiotsuObjectiveClaimIntent(
  this: OrchestrationDb,
  input: BeginMiotsuObjectiveClaimIntentInput
): MiotsuObjectiveClaimIntent {
  const now = new Date().toISOString()
  this.db.exec('BEGIN IMMEDIATE')
  try {
    const existing = this.getMiotsuObjectiveClaimIntent(input)
    if (existing !== null && existing.state === 'pending') {
      // The pending intent owns the reference and key, but only for the credential that created it.
      if (existing.credentialFingerprint !== input.credentialFingerprint) {
        throw new MiotsuClaimIntentCredentialError(
          'A pending claim intent belongs to a different credential.'
        )
      }
      this.db.exec('COMMIT')
      return existing
    }
    if (
      existing !== null &&
      existing.state === 'committed' &&
      existing.executionRef === input.executionRef &&
      existing.claimKey === input.claimKey &&
      existing.branch === input.branch &&
      existing.repository === input.repository &&
      existing.executionTarget === input.executionTarget &&
      existing.credentialFingerprint === input.credentialFingerprint
    ) {
      this.db.exec('COMMIT')
      return existing
    }
    if (existing !== null) {
      this.db
        .prepare(
          `DELETE FROM miotsu_objective_claim_intents
           WHERE installation_id = ? AND api_origin = ? AND account = ?
             AND objective_id = ? AND revision = ? AND graph_version = ?`
        )
        .run(
          input.installationId,
          input.apiOrigin,
          input.account,
          input.objectiveId,
          input.revision,
          input.graphVersion
        )
    }
    this.db
      .prepare(
        `INSERT INTO miotsu_objective_claim_intents (
           installation_id, api_origin, account, objective_id, revision, graph_version,
           execution_ref, claim_key, branch, repository, base_branch, execution_target,
           credential_fingerprint, state, run_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?)`
      )
      .run(
        input.installationId,
        input.apiOrigin,
        input.account,
        input.objectiveId,
        input.revision,
        input.graphVersion,
        input.executionRef,
        input.claimKey,
        input.branch,
        input.repository,
        input.baseBranch,
        input.executionTarget,
        input.credentialFingerprint,
        now,
        now
      )
    this.db.exec('COMMIT')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by the fixed query or the value stored by this module.
    return this.getMiotsuObjectiveClaimIntent(input) as MiotsuObjectiveClaimIntent
  } catch (error) {
    this.db.exec('ROLLBACK')
    throw error
  }
}

export function commitMiotsuObjectiveClaimIntent(
  this: OrchestrationDb,
  intent: MiotsuObjectiveClaimIntent,
  runId: string
): void {
  this.db
    .prepare(
      `UPDATE miotsu_objective_claim_intents
       SET state = 'committed', run_id = ?, updated_at = ?
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ? AND graph_version = ?
         AND execution_ref = ? AND claim_key = ?`
    )
    .run(
      runId,
      new Date().toISOString(),
      intent.installationId,
      intent.apiOrigin,
      intent.account,
      intent.objectiveId,
      intent.revision,
      intent.graphVersion,
      intent.executionRef,
      intent.claimKey
    )
}

export function abandonMiotsuObjectiveClaimIntent(
  this: OrchestrationDb,
  intent: MiotsuObjectiveClaimIntent,
  credentialFingerprint: string
): void {
  this.db
    .prepare(
      `UPDATE miotsu_objective_claim_intents
       SET state = 'abandoned', updated_at = ?
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ? AND graph_version = ?
         AND state = 'pending' AND execution_ref = ? AND claim_key = ?
         AND credential_fingerprint = ?`
    )
    .run(
      new Date().toISOString(),
      intent.installationId,
      intent.apiOrigin,
      intent.account,
      intent.objectiveId,
      intent.revision,
      intent.graphVersion,
      intent.executionRef,
      intent.claimKey,
      credentialFingerprint
    )
}

type MiotsuObjectiveClaimIntentRow = {
  installation_id: string
  api_origin: string
  account: string
  objective_id: string
  revision: number
  graph_version: string
  execution_ref: string
  claim_key: string
  branch: string
  repository: string
  base_branch: string
  execution_target: string
  credential_fingerprint: string
  state: string
  run_id: string | null
  created_at: string
  updated_at: string
}

function exposeClaimIntent(row: MiotsuObjectiveClaimIntentRow): MiotsuObjectiveClaimIntent {
  return {
    installationId: row.installation_id,
    apiOrigin: row.api_origin,
    account: row.account,
    objectiveId: row.objective_id,
    revision: row.revision,
    graphVersion: row.graph_version,
    executionRef: row.execution_ref,
    claimKey: row.claim_key,
    branch: row.branch,
    repository: row.repository,
    baseBranch: row.base_branch,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by the fixed query or the value stored by this module.
    executionTarget: row.execution_target as MiotsuObjectiveExecutionTarget,
    credentialFingerprint: row.credential_fingerprint,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by the fixed query or the value stored by this module.
    state: row.state as MiotsuObjectiveClaimIntent['state'],
    runId: row.run_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}
