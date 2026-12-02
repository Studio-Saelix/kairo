import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type {
  MiotsuObjectiveExecutionSnapshot,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation
} from '../../../shared/miotsu/miotsu-objective-types'
import { objectiveBindingKey } from './miotsu-objective-execution-binding'
import type { MiotsuObjectiveExecutionPorts } from './miotsu-objective-execution-ports'

export type MiotsuObjectiveCompletionEnvironment = Readonly<{
  db: OrchestrationDb
  ports: MiotsuObjectiveExecutionPorts
}>

/**
 * Calls the explicit completion operation only when every required issue gate passed and every
 * accepted receipt exists. A Miotsu outage leaves the verified work untouched for a retry.
 */
export async function completeObjectiveExecution(
  environment: MiotsuObjectiveCompletionEnvironment,
  association: MiotsuObjectiveRunAssociation,
  objective: MiotsuObjectiveRecord,
  snapshot: MiotsuObjectiveExecutionSnapshot
): Promise<{ completed: boolean; pending: boolean }> {
  const { db, ports } = environment
  const key = objectiveBindingKey(association)
  const bindings = new Map(snapshot.bindings.map((binding) => [binding.issueId, binding]))
  if (
    objective.requiredWork.some(
      (required) => bindings.get(required.issueId)?.gateState !== 'passed'
    )
  ) {
    return { completed: false, pending: false }
  }
  const receiptIds: string[] = []
  const receipts = db.listMiotsuObjectiveReceipts(association)
  for (const required of objective.requiredWork) {
    const receipt = receipts.find(
      (row) =>
        row.issue_id === required.issueId &&
        row.issue_kind === required.issueKind &&
        row.outcome === 'completed' &&
        receiptMatchesClaim(row.payload, association)
    )
    if (receipt === undefined) {
      return { completed: false, pending: true }
    }
    receiptIds.push(receipt.receipt_id)
  }
  if (snapshot.control.outcome === 'completed') {
    return { completed: true, pending: false }
  }
  if (ports.completeObjective === undefined) {
    return { completed: false, pending: false }
  }
  const completed = await ports.completeObjective({
    association,
    objective,
    receiptIds: [...new Set(receiptIds)].sort()
  })
  if (!completed.ok) {
    db.updateMiotsuObjectiveExecutionControl(key, {
      outcome: 'blocked',
      outcomeReason: completed.error?.message ?? 'Miotsu did not accept objective completion.'
    })
    await ports.reportStatus?.({
      association,
      objective,
      state: 'blocked',
      message: 'Every issue is verified; Miotsu has not accepted the completion yet.'
    })
    return { completed: false, pending: true }
  }
  db.updateMiotsuObjectiveExecutionControl(key, {
    outcome: 'completed',
    outcomeReason: null,
    completedAt: new Date().toISOString()
  })
  return { completed: true, pending: false }
}

function receiptMatchesClaim(
  payload: string | null,
  association: MiotsuObjectiveRunAssociation
): boolean {
  if (payload === null) {
    return false
  }
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Kairo wrote this payload from a receipt it built.
    const receipt = JSON.parse(payload) as {
      objectiveId?: string
      claimId?: string
      executionRef?: string
      revision?: number
    }
    return (
      receipt.objectiveId === association.objectiveId &&
      receipt.claimId === association.claimId &&
      receipt.executionRef === association.executionRef &&
      receipt.revision === association.revision
    )
  } catch {
    return false
  }
}
