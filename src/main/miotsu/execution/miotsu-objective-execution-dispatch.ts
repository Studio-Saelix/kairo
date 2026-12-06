import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type {
  MiotsuObjectiveExecutionSnapshot,
  MiotsuObjectiveIssueBinding,
  MiotsuObjectiveIssueGateSnapshot,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation,
  MiotsuObjectiveTaskDispatch
} from '../../../shared/miotsu/miotsu-objective-types'
import {
  checkMiotsuObjectiveDispatchConstraints,
  KAIRO_OBJECTIVE_EXECUTION_CAPABILITIES
} from './miotsu-objective-execution-constraints'
import type { MiotsuObjectiveExecutionPorts } from './miotsu-objective-execution-ports'
import { objectiveBindingKey } from './miotsu-objective-execution-binding'
import {
  attemptRetirementFailureMessage,
  objectiveBranchOccupiedBySibling
} from './miotsu-objective-attempt-retirement-recovery'
import { readObjectiveExecutionFence } from './miotsu-objective-execution-fence'
import { dispatchIntentIsInFlight, dispatchIsInFlight } from './miotsu-objective-dispatch-state'
import { readPrerequisiteMerges } from './miotsu-objective-prerequisite-merges'

export type MiotsuObjectiveDispatchOutcome =
  | { ok: true; tasks: MiotsuObjectiveTaskDispatch[] }
  | { ok: false; cancelled: boolean; reason?: string }

export async function dispatchReadyObjectiveTasks(
  db: OrchestrationDb,
  ports: MiotsuObjectiveExecutionPorts,
  association: MiotsuObjectiveRunAssociation,
  objective: MiotsuObjectiveRecord,
  snapshot: MiotsuObjectiveExecutionSnapshot,
  pause: (reason: string, actionKey: string) => void,
  /** Prerequisites whose merge landed during this advance; their dependents wait for the next tick. */
  mergedThisTick: ReadonlySet<number> = new Set()
): Promise<MiotsuObjectiveDispatchOutcome> {
  const fence = readObjectiveExecutionFence(db, association)
  if (fence !== 'live') {
    return { ok: false, cancelled: fence === 'cancelled' || fence === 'superseded' }
  }
  const key = objectiveBindingKey(association)
  const bindingsByTask = new Map(snapshot.bindings.map((binding) => [binding.taskId, binding]))
  const ready = db
    .listTasks({ runId: association.runId, ready: true })
    .filter((task) => bindingsByTask.has(task.id))
  if (ready.length > 0 && ports.dispatch === undefined) {
    const message =
      'dispatch unavailable: no launch adapter can start an objective Task; nothing is dispatched.'
    return { ok: false, cancelled: false, reason: message }
  }
  const capabilityLimit = Math.min(
    objective.constraints.maxConcurrentWorkers,
    objective.policy.maxConcurrentIssues
  )
  const dispatched: MiotsuObjectiveTaskDispatch[] = []
  for (const task of ready) {
    // A cancel or superseded revision during an awaited launch fences the next side effect.
    const current = readObjectiveExecutionFence(db, association)
    if (current !== 'live') {
      return { ok: false, cancelled: current === 'cancelled' || current === 'superseded' }
    }
    const active = db.listTasks({ runId: association.runId, status: 'dispatched' }).length
    if (active >= capabilityLimit) {
      break
    }
    const binding = db.getMiotsuObjectiveIssueBinding(
      key,
      bindingsByTask.get(task.id)?.issueId ?? -1
    )
    if (binding === null || binding.paused || binding.taskId !== task.id) {
      continue
    }
    // A durable Dispatch that has not settled is already this Task's launch; restart resumes it.
    if (
      binding.dispatchId !== null &&
      (dispatchIsInFlight(db, binding.dispatchId) || dispatchIntentIsInFlight(binding))
    ) {
      continue
    }
    // Reserve the one launch slot before any await, so a scheduler racing this advance loses.
    if (!db.reserveMiotsuObjectiveIssueDispatch(key, binding.issueId, `pending:${task.id}`)) {
      continue
    }
    // A prerequisite merged in this tick must finish on the base before any dependent starts.
    if (binding.dependsOn.some((dependency) => mergedThisTick.has(dependency))) {
      db.setMiotsuObjectiveIssueDispatch(key, binding.issueId, null)
      continue
    }
    const prerequisites = readPrerequisiteMerges(db, key, objective, binding)
    if (!prerequisites.ok) {
      // Eligibility is an invariant, not a timing hope: no merge record means no admission.
      db.setMiotsuObjectiveIssueDispatch(key, binding.issueId, null, prerequisites.message)
      continue
    }
    const checked = checkMiotsuObjectiveDispatchConstraints(
      objective,
      binding,
      association.branch,
      ports.capabilities ?? KAIRO_OBJECTIVE_EXECUTION_CAPABILITIES
    )
    if (!checked.ok) {
      // A post-start constraint refusal is a local gap; block and retry, never fail the revision.
      db.setMiotsuObjectiveIssueDispatch(key, binding.issueId, null, checked.message)
      return { ok: false, cancelled: false, reason: checked.message }
    }
    // A pull request that predates this attempt cannot prove fresh work. Retire it and the branch
    // reset it left behind; only this issue is held if the repair itself is refused.
    const stalePullRequest = await repairStalePullRequest(db, ports, association, binding)
    if (!stalePullRequest.ok) {
      db.setMiotsuObjectiveIssueDispatch(key, binding.issueId, null, stalePullRequest.message)
      db.setMiotsuObjectiveIssuePaused(key, binding.issueId, true, stalePullRequest.message)
      await ports.reportStatus?.({
        association,
        objective,
        state: 'blocked',
        message: stalePullRequest.retirementFailure ?? stalePullRequest.message
      })
      // A retirement that left the branch unrepaired is a hard block, never a reason to start a sibling.
      db.setMiotsuObjectiveIssueDispatch(key, binding.issueId, null, stalePullRequest.message)
      if (stalePullRequest.retirementFailure !== undefined) {
        pause(stalePullRequest.retirementFailure, `attempt_retirement_failed:${binding.issueId}:1`)
        return { ok: false, cancelled: false }
      }
      continue
    }
    // Fetch the pinned base, prove it contains the prerequisite merges and rebase this branch onto it.
    const synced = await syncBranchBeforeDispatch(
      ports,
      association,
      binding,
      prerequisites.mergeShas
    )
    if (!synced.ok) {
      db.setMiotsuObjectiveIssueDispatch(
        key,
        binding.issueId,
        null,
        `Issue ${binding.issueId} is not admitted: ${synced.message}`
      )
      continue
    }
    if (synced.baseSha !== null) {
      db.setMiotsuObjectiveIssueBaseSha(key, binding.issueId, synced.baseSha)
    }
    const launch = ports.dispatch
    if (launch === undefined) {
      const message = 'dispatch unavailable: no launch adapter can start an objective Task.'
      db.setMiotsuObjectiveIssueDispatch(key, binding.issueId, null, message)
      return { ok: false, cancelled: false, reason: message }
    }
    const launched = await launch({
      ...checked.dispatch,
      maxConcurrentWorkers: capabilityLimit
    })
    if (!launched.ok) {
      const message = `Issue ${binding.issueId} could not be launched: ${launched.message}`
      db.setMiotsuObjectiveIssueDispatch(key, binding.issueId, null, message)
      return { ok: false, cancelled: false, reason: message }
    }
    // The adapter must have admitted the Task; a Dispatch without an admitted Task is a failure.
    const admitted = db.getTask(task.id)?.status === 'dispatched'
    db.setMiotsuObjectiveIssueDispatch(
      key,
      binding.issueId,
      launched.dispatchId,
      admitted ? undefined : `Issue ${binding.issueId} was not admitted by the dispatch adapter.`
    )
    if (!admitted) {
      const message = `Issue ${binding.issueId} was not admitted by the dispatch adapter.`
      return { ok: false, cancelled: false, reason: message }
    }
    dispatched.push({ ...checked.dispatch, maxConcurrentWorkers: capabilityLimit })
  }
  return { ok: true, tasks: dispatched }
}

/**
 * Refreshes the objective branch before a worker starts. With prerequisite merges the adapter must
 * prove the fetched base contains each one; without an adapter such a start is refused.
 */
async function syncBranchBeforeDispatch(
  ports: MiotsuObjectiveExecutionPorts,
  association: MiotsuObjectiveRunAssociation,
  binding: MiotsuObjectiveIssueBinding,
  requiredMergeShas: readonly string[]
): Promise<{ ok: true; baseSha: string | null } | { ok: false; message: string }> {
  const sync = ports.syncBranch
  if (sync === undefined) {
    return requiredMergeShas.length === 0
      ? { ok: true, baseSha: null }
      : {
          ok: false,
          message: 'no branch sync adapter can prove the base contains the prerequisite merge.'
        }
  }
  const synced = await sync({
    repository: binding.repository,
    branch: association.branch,
    baseBranch: binding.baseBranch,
    requiredMergeShas,
    runTests: false
  })
  return synced.ok ? { ok: true, baseSha: synced.baseSha } : { ok: false, message: synced.message }
}

/**
 * A pull request opened before this attempt is stale evidence. Retire it with its branch state so
 * the issue starts from the base and can open its own pull request instead of reusing the old one.
 */
async function repairStalePullRequest(
  db: OrchestrationDb,
  ports: MiotsuObjectiveExecutionPorts,
  association: MiotsuObjectiveRunAssociation,
  binding: MiotsuObjectiveIssueBinding
): Promise<{ ok: true } | { ok: false; message: string; retirementFailure?: string }> {
  if (binding.issueKind !== 'code' || ports.findOpenPullRequest === undefined) {
    return { ok: true }
  }
  const found = await ports.findOpenPullRequest({
    repository: binding.repository,
    branch: association.branch,
    baseBranch: binding.baseBranch
  })
  if (!found.ok) {
    return {
      ok: false,
      message: `fresh_attempt_unverified: the open pull requests for ${binding.repository} ${association.branch} could not be read: ${found.message}`
    }
  }
  if (found.pullRequest === null) {
    return { ok: true }
  }
  // A sibling's pull request is not stale evidence; never close or reset under an undecided Task.
  if (
    objectiveBranchOccupiedBySibling(
      db,
      association,
      objectiveBindingKey(association),
      new Set([binding.issueId])
    )
  ) {
    return {
      ok: false,
      message: `stale_pull_request: another Task is running on ${association.branch}; issue ${binding.issueId} waits so it never closes or resets a live attempt.`
    }
  }
  const number =
    found.pullRequest.number > 0 ? `#${found.pullRequest.number}` : found.pullRequest.url
  if (ports.retireAttempt === undefined) {
    return {
      ok: false,
      message: `stale_pull_request: ${binding.repository} already has open pull request ${number} for ${association.branch} from an earlier attempt, and no retirement adapter can close it before issue ${binding.issueId} starts.`
    }
  }
  const reason = `stale_pull_request: issue ${binding.issueId} started on a branch whose open pull request ${number} belonged to an earlier attempt.`
  const retired = await ports.retireAttempt({
    repository: binding.repository,
    branch: association.branch,
    baseBranch: binding.baseBranch,
    issueId: binding.issueId,
    reason,
    pullRequest: found.pullRequest
  })
  if (!retired.ok) {
    // The stale attempt was not removed: keep its marker so a resume retries it before any dispatch.
    db.setMiotsuObjectiveIssueRetirement(objectiveBindingKey(association), binding.issueId, {
      state: 'failed',
      pullRequest: found.pullRequest,
      reason,
      error: retired.message,
      attempts: 1
    })
    return {
      ok: false,
      message: `stale_pull_request: open pull request ${number} for ${association.branch} could not be retired before issue ${binding.issueId} starts: ${retired.message}`,
      retirementFailure: attemptRetirementFailureMessage(
        binding.issueId,
        association.branch,
        retired.message
      )
    }
  }
  return { ok: true }
}

/** A missing observer blocks completion; it never falls back to the worker's task result. */
export function unobservedObjectiveGateSnapshot(
  binding: MiotsuObjectiveIssueBinding,
  capability?: string
): MiotsuObjectiveIssueGateSnapshot {
  const reason =
    capability ??
    `probe unavailable: no independent evidence source observed issue ${binding.issueId}.`
  return {
    issuePresent: true,
    repositoryState: 'unavailable',
    observationError: reason
  }
}
