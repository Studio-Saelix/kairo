import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'

/** A reserved or running Dispatch still owns its Task; a settled one lets a retry start fresh. */
export function dispatchIsInFlight(db: OrchestrationDb, dispatchId: string): boolean {
  const dispatch = db.getDispatchContextById(dispatchId)
  if (dispatch === undefined) {
    return false
  }
  const worker = db.getWorkerDispatch(dispatchId)
  if (worker !== undefined) {
    return !['succeeded', 'failed', 'stopped', 'abandoned'].includes(worker.state)
  }
  return dispatch.status === 'pending' || dispatch.status === 'dispatched'
}
