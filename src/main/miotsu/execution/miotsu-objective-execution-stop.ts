import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { MiotsuObjectiveRunAssociation } from '../../../shared/miotsu/miotsu-objective-types'
import type { MiotsuObjectiveExecutor } from './miotsu-objective-executor'

export function fenceRunExecution(
  executor: MiotsuObjectiveExecutor,
  association: MiotsuObjectiveRunAssociation,
  runId: string,
  reason: string,
  actionKey?: string
) {
  return executor.cancel(association, reason, actionKey ?? `fence:${runId}`)
}

/** Fence first, then stop every launched Dispatch; one failure keeps the stop retryable. */
export async function stopRunExecution(
  db: OrchestrationDb,
  executor: MiotsuObjectiveExecutor,
  stopWorker: ((dispatchId: string) => Promise<void>) | undefined,
  association: MiotsuObjectiveRunAssociation,
  runId: string,
  reason: string,
  actionKey?: string
) {
  const snapshot = executor.cancel(association, reason, actionKey ?? `stop:${runId}`)
  const failures: string[] = []
  for (const binding of db.listMiotsuObjectiveIssueBindings({
    installationId: association.installationId,
    apiOrigin: association.apiOrigin,
    account: association.account,
    objectiveId: association.objectiveId,
    revision: association.revision
  })) {
    if (binding.dispatchId === null || binding.dispatchId.startsWith('pending:')) {
      continue
    }
    try {
      await stopWorker?.(binding.dispatchId)
    } catch (error) {
      failures.push(
        `${binding.dispatchId}: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }
  if (failures.length > 0) {
    throw new Error(`Could not stop every Dispatch for Run ${runId}: ${failures.join('; ')}`)
  }
  return snapshot
}

export function executionSnapshotOf(
  db: OrchestrationDb,
  association: MiotsuObjectiveRunAssociation
) {
  return db.getMiotsuObjectiveExecutionSnapshot({
    installationId: association.installationId,
    apiOrigin: association.apiOrigin,
    account: association.account,
    objectiveId: association.objectiveId,
    revision: association.revision,
    runId: association.runId,
    graphVersion: association.graphVersion
  })
}
