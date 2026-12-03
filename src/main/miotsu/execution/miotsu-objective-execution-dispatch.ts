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
import { readObjectiveExecutionFence } from './miotsu-objective-execution-fence'
import { dispatchIsInFlight } from './miotsu-objective-dispatch-state'
import { readPrerequisiteMerges } from './miotsu-objective-prerequisite-merges'

export type MiotsuObjectiveDispatchOutcome =
  | { ok: true; tasks: MiotsuObjectiveTaskDispatch[] }
  | { ok: false; cancelled: boolean }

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
    pause(message, 'dispatch_adapter_missing')
    await ports.reportUnsupported?.({
      association,
      objective,
      message: `unsupported_capability: ${message}`
    })
    return { ok: false, cancelled: false }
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
    if (binding.dispatchId !== null && dispatchIsInFlight(db, binding.dispatchId)) {
      continue
    }
    // A prerequisite merged in this tick must finish on the base before any dependent starts.
    if (binding.dependsOn.some((dependency) => mergedThisTick.has(dependency))) {
      continue
    }
    const prerequisites = readPrerequisiteMerges(db, key, objective, binding)
    if (!prerequisites.ok) {
      // Eligibility is an invariant, not a timing hope: no merge record means no admission.
      continue
    }
    const checked = checkMiotsuObjectiveDispatchConstraints(
      objective,
      binding,
      association.branch,
      ports.capabilities ?? KAIRO_OBJECTIVE_EXECUTION_CAPABILITIES
    )
    if (!checked.ok) {
      pause(checked.message, `unsupported_capability:${binding.issueId}`)
      await ports.reportUnsupported?.({
        association,
        objective,
        message: `unsupported_capability: ${checked.message}`
      })
      return { ok: false, cancelled: false }
    }
    // A pull request that predates this attempt cannot prove fresh work; refuse before launching.
    const stalePullRequest = await findStalePullRequest(ports, binding, association.branch)
    if (!stalePullRequest.ok) {
      db.setMiotsuObjectiveIssueDispatch(key, binding.issueId, null, stalePullRequest.message)
      pause(stalePullRequest.message, `stale_pull_request:${binding.issueId}`)
      await ports.reportStatus?.({
        association,
        objective,
        state: 'blocked',
        message: stalePullRequest.message
      })
      return { ok: false, cancelled: false }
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
      return { ok: false, cancelled: false }
    }
    const launched = await launch({
      ...checked.dispatch,
      maxConcurrentWorkers: capabilityLimit
    })
    if (!launched.ok) {
      const message = `Issue ${binding.issueId} could not be launched: ${launched.message}`
      db.setMiotsuObjectiveIssueDispatch(key, binding.issueId, null, message)
      pause(message, `dispatch_failed:${binding.issueId}`)
      await ports.reportUnsupported?.({
        association,
        objective,
        message: `unsupported_capability: ${launched.code ?? 'launch_failed'}: ${launched.message}`
      })
      return { ok: false, cancelled: false }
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
      pause(message, `dispatch_not_admitted:${binding.issueId}`)
      await ports.reportUnsupported?.({
        association,
        objective,
        message: `unsupported_capability: ${message}`
      })
      return { ok: false, cancelled: false }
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

/** A pull request opened before this attempt is stale evidence; the issue must not run on it. */
async function findStalePullRequest(
  ports: MiotsuObjectiveExecutionPorts,
  binding: MiotsuObjectiveIssueBinding,
  branch: string
): Promise<{ ok: true; pullRequest: null } | { ok: false; message: string }> {
  if (binding.issueKind !== 'code' || ports.findOpenPullRequest === undefined) {
    return { ok: true, pullRequest: null }
  }
  const found = await ports.findOpenPullRequest({
    repository: binding.repository,
    branch,
    baseBranch: binding.baseBranch
  })
  if (!found.ok) {
    return {
      ok: false,
      message: `fresh_attempt_unverified: the open pull requests for ${binding.repository} ${branch} could not be read: ${found.message}`
    }
  }
  if (found.pullRequest === null) {
    return { ok: true, pullRequest: null }
  }
  const number =
    found.pullRequest.number > 0 ? `#${found.pullRequest.number}` : found.pullRequest.url
  return {
    ok: false,
    message: `stale_pull_request: ${binding.repository} already has open pull request ${number} for ${branch} from an earlier attempt; close it before issue ${binding.issueId} starts so this attempt creates its own branch and pull request.`
  }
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
