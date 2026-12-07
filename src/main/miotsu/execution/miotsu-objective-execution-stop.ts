import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { MiotsuObjectiveRunAssociation } from '../../../shared/miotsu/miotsu-objective-types'
import type { WorkerStopReceipt } from '../../../shared/orchestration/workers/orchestration-worker-stop-receipt'
import type { MiotsuObjectiveExecutor } from './miotsu-objective-executor'

/** A worker row settled by an exit proves no process of its own remains. */
const EXIT_PROVEN_STATES = new Set(['stopped', 'succeeded', 'failed'])

export function fenceRunExecution(
  executor: MiotsuObjectiveExecutor,
  association: MiotsuObjectiveRunAssociation,
  runId: string,
  reason: string,
  actionKey?: string
) {
  return executor.cancel(association, reason, actionKey ?? `fence:${runId}`)
}

/**
 * A stop is proven only when its receipt names a settled worker and every helper under it settled
 * too; a "stopping" row or an unconfirmed helper still owes a live process.
 */
export function dispatchStopProven(receipt: WorkerStopReceipt): boolean {
  if (receipt.helperStopError !== undefined) {
    return false
  }
  if (
    receipt.helpers?.some(
      (helper) => helper.outcome === 'unconfirmed' || helper.outcome === 'starting'
    ) === true
  ) {
    return false
  }
  if (receipt.state === 'stopped') {
    return true
  }
  return receipt.alreadySettled && EXIT_PROVEN_STATES.has(receipt.state)
}

/** Fence first, then stop every launched Dispatch and refuse to settle while one is unproven. */
export async function stopRunExecution(
  db: OrchestrationDb,
  executor: MiotsuObjectiveExecutor,
  stopWorker: ((dispatchId: string) => Promise<WorkerStopReceipt>) | undefined,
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
    if (stopWorker === undefined) {
      failures.push(`${binding.dispatchId}: no worker stop is available on this runtime`)
      continue
    }
    try {
      const receipt = await stopWorker(binding.dispatchId)
      if (!dispatchStopProven(receipt)) {
        failures.push(
          `${binding.dispatchId}: ${receipt.lastError ?? receipt.reason ?? `the worker is ${receipt.state}`}`
        )
      }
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
