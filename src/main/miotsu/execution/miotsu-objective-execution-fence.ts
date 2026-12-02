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
  return latest !== null && latest.revision > association.revision ? 'superseded' : 'live'
}
