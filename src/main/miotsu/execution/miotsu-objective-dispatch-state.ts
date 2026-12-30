import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { MiotsuObjectiveIssueBinding } from '../../../shared/miotsu/miotsu-objective-types'

/** A reserved launch intent that has not become a Dispatch yet, briefly held across a restart. */
export function dispatchIntentIsInFlight(
  binding: Pick<MiotsuObjectiveIssueBinding, 'dispatchId' | 'updatedAt'>,
  now = Date.now(),
  leaseMs = 2 * 60 * 1000
): boolean {
  return (
    binding.dispatchId !== null &&
    binding.dispatchId.startsWith('pending:') &&
    now - Date.parse(binding.updatedAt) < leaseMs
  )
}

/** A reserved or running Dispatch still owns its Task; a settled one lets a retry start fresh. */
export function dispatchIsInFlight(db: OrchestrationDb, dispatchId: string): boolean {
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  if (dispatch === undefined) {
    return false
  }
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  if (worker !== undefined) {
    return !['succeeded', 'failed', 'stopped', 'abandoned'].includes(worker.state)
  }
  return dispatch.status === 'pending' || dispatch.status === 'dispatched'
}
