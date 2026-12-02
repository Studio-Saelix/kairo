import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type {
  MiotsuObjectiveIssueBinding,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation
} from '../../../shared/miotsu/miotsu-objective-types'
import { objectiveBindingKey } from './miotsu-objective-execution-binding'
import type { MiotsuObjectiveExecutionPorts } from './miotsu-objective-execution-ports'

export type MiotsuObjectiveGateFailureEnvironment = Readonly<{
  db: OrchestrationDb
  ports: MiotsuObjectiveExecutionPorts
}>

export type MiotsuObjectiveGateFailurePause = (reason: string, actionKey: string) => void

/** Records a failed issue gate, failing its Task and pausing only unenforceable constraints. */
export async function failObjectiveIssueGate(
  environment: MiotsuObjectiveGateFailureEnvironment,
  association: MiotsuObjectiveRunAssociation,
  objective: MiotsuObjectiveRecord,
  binding: MiotsuObjectiveIssueBinding,
  code: string,
  message: string,
  unsupported: boolean,
  pause: MiotsuObjectiveGateFailurePause
): Promise<'failed' | 'paused'> {
  const { db, ports } = environment
  const reason = `${code}: ${message}`
  db.db.exec('BEGIN IMMEDIATE')
  try {
    db.setMiotsuObjectiveIssueGate(
      objectiveBindingKey(association),
      binding.issueId,
      'failed',
      reason
    )
    db.setTaskCompletionGate(binding.taskId, 'failed', reason)
    db.updateTaskStatus(binding.taskId, 'failed', JSON.stringify({ code, message }))
    db.updateMiotsuObjectiveExecutionControl(objectiveBindingKey(association), {
      outcome: 'blocked',
      outcomeReason: reason
    })
    db.db.exec('COMMIT')
  } catch (error) {
    if (db.db.isTransaction) {
      db.db.exec('ROLLBACK')
    }
    throw error
  }
  if (!unsupported) {
    await ports.reportStatus?.({
      association,
      objective,
      state: 'blocked',
      message: `Issue ${binding.issueId} failed its completion gate: ${message}`
    })
    return 'failed'
  }
  pause(reason, `unsupported_capability:${binding.issueId}`)
  await ports.reportUnsupported?.({ association, objective, message: reason })
  return 'paused'
}
