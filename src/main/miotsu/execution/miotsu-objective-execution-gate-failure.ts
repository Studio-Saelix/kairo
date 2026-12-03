import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type {
  MiotsuObjectiveIssueBinding,
  MiotsuObjectiveIssueGateSnapshot,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation
} from '../../../shared/miotsu/miotsu-objective-types'
import { objectiveBindingKey } from './miotsu-objective-execution-binding'
import type {
  MiotsuObjectiveExecutionPorts,
  MiotsuObjectiveOpenPullRequest
} from './miotsu-objective-execution-ports'

export type MiotsuObjectiveGateFailureEnvironment = Readonly<{
  db: OrchestrationDb
  ports: MiotsuObjectiveExecutionPorts
}>

export type MiotsuObjectiveGateFailurePause = (reason: string, actionKey: string) => void

/** The pull request the failed attempt opened, when the probe observed it still open. */
export type MiotsuObjectiveFailedAttempt = Readonly<{
  pullRequest: MiotsuObjectiveOpenPullRequest | null
}>

export function failedAttemptFromSnapshot(
  observed: MiotsuObjectiveIssueGateSnapshot
): MiotsuObjectiveFailedAttempt {
  const pullRequest =
    observed.evidence?.implementation?.prRefs.find(
      (ref) =>
        ref.state !== 'merged' &&
        ref.state !== 'closed' &&
        (ref.number !== undefined || ref.url.length > 0)
    ) ?? null
  return {
    pullRequest:
      pullRequest === null ? null : { number: pullRequest.number ?? 0, url: pullRequest.url }
  }
}

/** Records a failed issue gate, failing its Task and pausing only unenforceable constraints. */
export async function failObjectiveIssueGate(
  environment: MiotsuObjectiveGateFailureEnvironment,
  association: MiotsuObjectiveRunAssociation,
  objective: MiotsuObjectiveRecord,
  binding: MiotsuObjectiveIssueBinding,
  code: string,
  message: string,
  unsupported: boolean,
  pause: MiotsuObjectiveGateFailurePause,
  attempt?: MiotsuObjectiveFailedAttempt
): Promise<'failed' | 'paused'> {
  const { db, ports } = environment
  // A failed verification must not leave its pull request and commits on the shared branch.
  const retirement = unsupported
    ? null
    : await retireFailedAttempt(environment, association, binding, `${code}: ${message}`, attempt)
  const reason = retirement === null ? `${code}: ${message}` : `${code}: ${message}\n${retirement}`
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

/**
 * Closes the attempt's pull request and resets the shared branch to the base. It is skipped while
 * another Task is running on that branch, because the reset would discard live work.
 */
async function retireFailedAttempt(
  environment: MiotsuObjectiveGateFailureEnvironment,
  association: MiotsuObjectiveRunAssociation,
  binding: MiotsuObjectiveIssueBinding,
  reason: string,
  attempt: MiotsuObjectiveFailedAttempt | undefined
): Promise<string | null> {
  const { db, ports } = environment
  if (binding.issueKind !== 'code' || ports.retireAttempt === undefined) {
    return null
  }
  const anotherTaskRunning = db
    .listTasks({ runId: association.runId })
    .some((task) => task.id !== binding.taskId && task.status === 'dispatched')
  if (anotherTaskRunning) {
    return `retired_attempt: skipped because another Task is running on ${association.branch}.`
  }
  const retired = await ports.retireAttempt({
    repository: binding.repository,
    branch: association.branch,
    baseBranch: binding.baseBranch,
    issueId: binding.issueId,
    reason,
    pullRequest: attempt?.pullRequest ?? null
  })
  if (!retired.ok) {
    return `retired_attempt_failed: ${retired.message}`
  }
  return `retired_attempt: ${retired.closedPullRequest ? 'closed its pull request and ' : ''}${retired.resetBranch ? 'reset' : 'kept'} ${association.branch} at ${retired.baseSha}.`
}
