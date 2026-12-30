import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type {
  MiotsuObjectiveAttemptRetirement,
  MiotsuObjectiveIssueBinding,
  MiotsuObjectiveIssueGateSnapshot,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation
} from '../../../shared/miotsu/miotsu-objective-types'
import { objectiveBindingKey } from './miotsu-objective-execution-binding'
import {
  attemptRetirementFailureMessage,
  objectiveBranchOccupiedBySibling
} from './miotsu-objective-attempt-retirement-recovery'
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
  const reason =
    retirement === null ? `${code}: ${message}` : `${code}: ${message}\n${retirement.message}`
  let retirementFailure: string | null = null
  if (retirement?.kind === 'failed') {
    // A close or reset that did not complete leaves failed commits on the branch: fail closed.
    retirementFailure = attemptRetirementFailureMessage(
      binding.issueId,
      association.branch,
      retirement.error
    )
    pause(retirementFailure, `attempt_retirement_failed:${binding.issueId}:${retirement.attempts}`)
  }
  db.db.exec('BEGIN IMMEDIATE')
  try {
    db.setMiotsuObjectiveIssueGate(
      objectiveBindingKey(association),
      binding.issueId,
      'failed',
      reason
    )
    db.tasks.setTaskCompletionGate(binding.taskId, 'failed', reason)
    db.taskStatus.updateTaskStatus(binding.taskId, 'failed', JSON.stringify({ code, message }))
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
      message:
        retirementFailure ?? `Issue ${binding.issueId} failed its completion gate: ${message}`
    })
    return 'failed'
  }
  pause(reason, `unsupported_capability:${binding.issueId}`)
  await ports.reportUnsupported?.({ association, objective, message: reason })
  return 'paused'
}

type FailedAttemptRetirement =
  | { kind: 'deferred'; message: string }
  | { kind: 'retired'; message: string }
  | { kind: 'failed'; message: string; error: string; attempts: number }

/**
 * Retires the attempt's pull request and resets the shared branch to the base. Beside a live sibling
 * the retirement is persisted as pending, so the scheduler completes it once that sibling settles.
 */
async function retireFailedAttempt(
  environment: MiotsuObjectiveGateFailureEnvironment,
  association: MiotsuObjectiveRunAssociation,
  binding: MiotsuObjectiveIssueBinding,
  reason: string,
  attempt: MiotsuObjectiveFailedAttempt | undefined
): Promise<FailedAttemptRetirement | null> {
  const { db, ports } = environment
  if (binding.issueKind !== 'code' || ports.retireAttempt === undefined) {
    return null
  }
  const key = objectiveBindingKey(association)
  const previous = db.getMiotsuObjectiveIssueBinding(key, binding.issueId)?.retirement ?? null
  const attempts = (previous?.attempts ?? 0) + 1
  const pending: MiotsuObjectiveAttemptRetirement = {
    state: 'pending',
    pullRequest: attempt?.pullRequest ?? null,
    reason,
    error: null,
    attempts
  }
  const anotherSiblingUndecided = objectiveBranchOccupiedBySibling(
    db,
    association,
    key,
    new Set([binding.issueId])
  )
  if (anotherSiblingUndecided) {
    db.setMiotsuObjectiveIssueRetirement(key, binding.issueId, pending)
    return {
      kind: 'deferred',
      message: `retired_attempt: pending until every sibling on ${association.branch} is decided.`
    }
  }
  // The marker is durable before the side effects, so a crash or a failed reset is recoverable.
  db.setMiotsuObjectiveIssueRetirement(key, binding.issueId, pending)
  const retired = await ports.retireAttempt({
    repository: binding.repository,
    branch: association.branch,
    baseBranch: binding.baseBranch,
    issueId: binding.issueId,
    reason,
    pullRequest: attempt?.pullRequest ?? null
  })
  if (!retired.ok) {
    db.setMiotsuObjectiveIssueRetirement(key, binding.issueId, {
      ...pending,
      state: 'failed',
      error: retired.message
    })
    return {
      kind: 'failed',
      message: `retired_attempt_failed: ${retired.message}`,
      error: retired.message,
      attempts
    }
  }
  db.setMiotsuObjectiveIssueRetirement(key, binding.issueId, null)
  return {
    kind: 'retired',
    message: `retired_attempt: ${retired.closedPullRequest ? 'closed its pull request and ' : ''}${retired.resetBranch ? 'reset' : 'kept'} ${association.branch} at ${retired.baseSha}.`
  }
}
