import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { MiotsuObjectiveRunAssociation } from '../../../shared/miotsu/miotsu-objective-types'
import { objectiveBindingKey } from './miotsu-objective-execution-binding'

export type MiotsuObjectiveExecutionFence = 'live' | 'paused' | 'cancelled' | 'superseded'

/**
 * Re-reads durable authority before a side effect. A cancelled, paused, superseded or retired
 * association fences the next dispatch, gate evaluation or merge.
 */
export function readObjectiveExecutionFence(
  db: OrchestrationDb,
  association: MiotsuObjectiveRunAssociation
): MiotsuObjectiveExecutionFence {
  const control = db.getMiotsuObjectiveExecutionControl(objectiveBindingKey(association))
  if (control?.cancelled === true) {
    return 'cancelled'
  }
  if (control?.paused === true) {
    return 'paused'
  }
  const run = db.getMiotsuObjectiveRunByRunId(association.runId)
  if (
    run === null ||
    !run.started ||
    run.claimState !== 'started' ||
    run.connectionState === 'retired' ||
    run.revision !== association.revision ||
    run.graphVersion !== association.graphVersion
  ) {
    return 'superseded'
  }
  const latest = db.getLatestMiotsuObjectiveRun(
    association.installationId,
    association.apiOrigin,
    association.account,
    association.objectiveId
  )
  if (latest !== null && latest.revision > association.revision) {
    return 'superseded'
  }
  // A lease that expired or moved to another owner fences the next probe, gate or merge.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this fixed query selects the lease row.
  const lease = db.db
    .prepare(
      `SELECT owner_run_id, expires_at FROM miotsu_objective_leases
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ?`
    )
    .get(
      association.installationId,
      association.apiOrigin,
      association.account,
      association.objectiveId,
      association.revision
    ) as { owner_run_id: string; expires_at: number } | undefined
  if (lease === undefined || lease.expires_at <= Date.now()) {
    return 'paused'
  }
  if (run.executionOwnerId !== null && lease.owner_run_id !== run.executionOwnerId) {
    return 'paused'
  }
  return 'live'
}
