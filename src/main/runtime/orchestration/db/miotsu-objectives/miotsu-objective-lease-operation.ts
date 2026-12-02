import type { OrchestrationDb } from '../orchestration-db'

export type MiotsuObjectiveLeaseInput = Readonly<{
  installationId: string
  apiOrigin: string
  account: string
  objectiveId: string
  revision: number
  ownerRunId: string
  leaseToken: string
  nowMs: number
  ttlMs: number
}>

/** Exclusive execution ownership for one revision; a live foreign lease forbids start/recovery. */
export function acquireMiotsuObjectiveLease(
  this: OrchestrationDb,
  input: MiotsuObjectiveLeaseInput
): boolean {
  const now = new Date(input.nowMs).toISOString()
  this.db.exec('BEGIN IMMEDIATE')
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by the fixed query or the value stored by this module.
    const row = this.db
      .prepare(
        `SELECT owner_run_id, expires_at FROM miotsu_objective_leases
         WHERE installation_id = ? AND api_origin = ? AND account = ?
           AND objective_id = ? AND revision = ?`
      )
      .get(
        input.installationId,
        input.apiOrigin,
        input.account,
        input.objectiveId,
        input.revision
      ) as { owner_run_id: string; expires_at: number } | undefined
    if (
      row !== undefined &&
      row.owner_run_id !== input.ownerRunId &&
      row.expires_at > input.nowMs
    ) {
      this.db.exec('COMMIT')
      return false
    }
    this.db
      .prepare(
        `INSERT INTO miotsu_objective_leases (
           installation_id, api_origin, account, objective_id, revision,
           owner_run_id, lease_token, expires_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(installation_id, api_origin, account, objective_id, revision)
         DO UPDATE SET owner_run_id = excluded.owner_run_id,
                       lease_token = excluded.lease_token,
                       expires_at = excluded.expires_at,
                       updated_at = excluded.updated_at`
      )
      .run(
        input.installationId,
        input.apiOrigin,
        input.account,
        input.objectiveId,
        input.revision,
        input.ownerRunId,
        input.leaseToken,
        input.nowMs + input.ttlMs,
        now
      )
    this.db.exec('COMMIT')
    return true
  } catch (error) {
    this.db.exec('ROLLBACK')
    throw error
  }
}

export function releaseMiotsuObjectiveLease(
  this: OrchestrationDb,
  input: Readonly<{
    installationId: string
    apiOrigin: string
    account: string
    objectiveId: string
    revision: number
    ownerId: string
  }>
): void {
  this.db
    .prepare(
      `DELETE FROM miotsu_objective_leases
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ? AND owner_run_id = ?`
    )
    .run(
      input.installationId,
      input.apiOrigin,
      input.account,
      input.objectiveId,
      input.revision,
      input.ownerId
    )
}
