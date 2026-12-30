import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type {
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation
} from '../../../shared/miotsu/miotsu-objective-types'
import {
  objectiveBindingKey,
  pauseMiotsuObjectiveExecution
} from './miotsu-objective-execution-binding'
import type { MiotsuObjectiveExecutionPorts } from './miotsu-objective-execution-ports'

export type MiotsuObjectiveRetirementEnvironment = Readonly<{
  db: OrchestrationDb
  ports: MiotsuObjectiveExecutionPorts
}>

/** The operator-facing reason a blocked retirement keeps the next issue from starting. */
export function attemptRetirementFailureMessage(
  issueId: number,
  branch: string,
  error: string
): string {
  return `attempt_retirement_failed: issue ${issueId}'s failed attempt on ${branch} was not retired: ${error} Recovery: close the failed pull request and reset ${branch} to its base, then resume the objective; no next issue starts until that succeeds.`
}

/**
 * A sibling keeps the shared branch occupied until its work is fully decided. A dispatched Task is
 * live, and a completed Task whose gate has not recorded a pass or fail may still merge; resetting
 * under either would drop its commits. A ready or pending sibling owns no commits yet, so it never
 * blocks the reset.
 */
export function objectiveBranchOccupiedBySibling(
  db: OrchestrationDb,
  association: MiotsuObjectiveRunAssociation,
  key: ReturnType<typeof objectiveBindingKey>,
  ignoringIssueIds: ReadonlySet<number>
): boolean {
  // A review Dispatch shares the Run and the branch checkout, so any live Dispatch owns it.
  if (
    db.tasks.listTasks({ runId: association.runId }).some((task) => task.status === 'dispatched')
  ) {
    return true
  }
  for (const binding of db.listMiotsuObjectiveIssueBindings(key)) {
    if (ignoringIssueIds.has(binding.issueId)) {
      continue
    }
    const task = db.tasks.getTask(binding.taskId)
    if (task === undefined) {
      continue
    }
    if (task.status === 'dispatched') {
      return true
    }
    // Completed but still pending (or merging) means no pass or fail decision exists yet.
    if (task.status === 'completed' && binding.gateState === 'pending') {
      return true
    }
  }
  return false
}

/**
 * Retires every deferred or failed attempt once every sibling on the shared branch is decided, then
 * clears the pauses that waited on the failed pull request so their issues can start in this tick.
 */
export async function settlePendingObjectiveAttemptRetirements(
  environment: MiotsuObjectiveRetirementEnvironment,
  association: MiotsuObjectiveRunAssociation,
  objective: MiotsuObjectiveRecord
): Promise<{ blocked: boolean }> {
  const { db, ports } = environment
  const key = objectiveBindingKey(association)
  const pending = db
    .listMiotsuObjectiveIssueBindings(key)
    .filter((binding) => binding.retirement !== null)
  if (pending.length === 0) {
    return { blocked: false }
  }
  // The reset would discard a sibling's undecided work, so the retirement waits for the branch.
  const retiring = new Set(pending.map((binding) => binding.issueId))
  if (objectiveBranchOccupiedBySibling(db, association, key, retiring)) {
    return { blocked: false }
  }
  const retire = ports.retireAttempt
  if (retire === undefined) {
    const first = pending[0]
    const reason = attemptRetirementFailureMessage(
      first.issueId,
      association.branch,
      'no retirement adapter is available'
    )
    const attempts = (first.retirement?.attempts ?? 0) + 1
    db.setMiotsuObjectiveIssueRetirement(key, first.issueId, {
      state: 'failed',
      pullRequest: first.retirement?.pullRequest ?? null,
      reason: first.retirement?.reason ?? reason,
      error: 'no retirement adapter is available',
      attempts
    })
    pauseMiotsuObjectiveExecution(
      db,
      association,
      reason,
      `attempt_retirement_failed:${first.issueId}:${attempts}`
    )
    await ports.reportStatus?.({ association, objective, state: 'blocked', message: reason })
    return { blocked: true }
  }
  for (const binding of pending) {
    const retirement = binding.retirement
    if (retirement === null) {
      continue
    }
    const retired = await retire({
      repository: binding.repository,
      branch: association.branch,
      baseBranch: binding.baseBranch,
      issueId: binding.issueId,
      reason: retirement.reason,
      pullRequest: retirement.pullRequest
    })
    if (!retired.ok) {
      const attempts = retirement.attempts + 1
      db.setMiotsuObjectiveIssueRetirement(key, binding.issueId, {
        ...retirement,
        state: 'failed',
        error: retired.message,
        attempts
      })
      const reason = attemptRetirementFailureMessage(
        binding.issueId,
        association.branch,
        retired.message
      )
      pauseMiotsuObjectiveExecution(
        db,
        association,
        reason,
        `attempt_retirement_failed:${binding.issueId}:${attempts}`
      )
      await ports.reportStatus?.({ association, objective, state: 'blocked', message: reason })
      return { blocked: true }
    }
    db.setMiotsuObjectiveIssueRetirement(key, binding.issueId, null)
  }
  resumeStalePullRequestPauses(db, key)
  return { blocked: false }
}

/** An issue paused only because the failed sibling's pull request was still open may now start. */
function resumeStalePullRequestPauses(
  db: OrchestrationDb,
  key: ReturnType<typeof objectiveBindingKey>
): void {
  for (const binding of db.listMiotsuObjectiveIssueBindings(key)) {
    if (!binding.paused || binding.lastError?.startsWith('stale_pull_request') !== true) {
      continue
    }
    const status = db.tasks.getTask(binding.taskId)?.status
    if (status !== 'ready' && status !== 'pending') {
      continue
    }
    db.setMiotsuObjectiveIssuePaused(key, binding.issueId, false)
  }
}
