import { randomBytes } from 'node:crypto'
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
import { dispatchIntentIsInFlight, dispatchIsInFlight } from './miotsu-objective-dispatch-state'
import { readPrerequisiteMerges } from './miotsu-objective-prerequisite-merges'
import { syncBranchBeforeDispatch } from './miotsu-objective-branch-sync-before-dispatch'
import { repairStalePullRequest } from './miotsu-objective-stale-pull-request'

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
  const ready = db.tasks
    .listTasks({ runId: association.runId, ready: true })
    .filter((task) => bindingsByTask.has(task.id))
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
    const active = db.tasks.listTasks({ runId: association.runId, status: 'dispatched' }).length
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
    const intentId = `pending:${task.id}:${randomBytes(8).toString('hex')}`
    if (!db.reserveMiotsuObjectiveIssueDispatch(key, binding.issueId, intentId)) {
      continue
    }
    const leaseMs = 2 * 60 * 1000
    let leaseLost = false
    // Renew well inside the lease; the callback must never let a closed database escape.
    const heartbeat = setInterval(
      () => {
        try {
          if (!db.renewMiotsuObjectiveIssueDispatch(key, binding.issueId, intentId)) {
            leaseLost = true
          }
        } catch {
          leaseLost = true
        }
      },
      Math.max(10_000, Math.floor(leaseMs / 4))
    )
    heartbeat.unref?.()
    try {
      // A prerequisite merged in this tick must finish on the base before any dependent starts.
      if (binding.dependsOn.some((dependency) => mergedThisTick.has(dependency))) {
        db.releaseMiotsuObjectiveIssueDispatch(key, binding.issueId, intentId)
        continue
      }
      const prerequisites = readPrerequisiteMerges(db, key, objective, binding)
      if (!prerequisites.ok) {
        // Eligibility is an invariant, not a timing hope: no merge record means no admission.
        db.releaseMiotsuObjectiveIssueDispatch(
          key,
          binding.issueId,
          intentId,
          prerequisites.message
        )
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
        db.releaseMiotsuObjectiveIssueDispatch(key, binding.issueId, intentId, checked.message)
        return { ok: false, cancelled: false, reason: checked.message }
      }
      // A pull request that predates this attempt cannot prove fresh work. Retire it and the branch
      // reset it left behind; only this issue is held if the repair itself is refused.
      const stalePullRequest = await repairStalePullRequest(db, ports, association, binding)
      if (!stalePullRequest.ok) {
        db.releaseMiotsuObjectiveIssueDispatch(
          key,
          binding.issueId,
          intentId,
          stalePullRequest.message
        )
        db.setMiotsuObjectiveIssuePaused(key, binding.issueId, true, stalePullRequest.message)
        await ports.reportStatus?.({
          association,
          objective,
          state: 'blocked',
          message: stalePullRequest.retirementFailure ?? stalePullRequest.message
        })
        // A retirement that left the branch unrepaired is a hard block, never a reason to start a sibling.
        if (stalePullRequest.retirementFailure !== undefined) {
          pause(
            stalePullRequest.retirementFailure,
            `attempt_retirement_failed:${binding.issueId}:1`
          )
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
        db.releaseMiotsuObjectiveIssueDispatch(
          key,
          binding.issueId,
          intentId,
          `Issue ${binding.issueId} is not admitted: ${synced.message}`
        )
        continue
      }
      // A cancel during the awaited sync must refuse the launch instead of starting a worker.
      const fence = readObjectiveExecutionFence(db, association)
      if (fence !== 'live') {
        db.releaseMiotsuObjectiveIssueDispatch(key, binding.issueId, intentId)
        return { ok: false, cancelled: fence === 'cancelled' || fence === 'superseded' }
      }
      if (synced.baseSha !== null) {
        db.setMiotsuObjectiveIssueBaseSha(key, binding.issueId, synced.baseSha)
      }
      const launch = ports.dispatch
      if (launch === undefined) {
        const message = 'dispatch unavailable: no launch adapter can start an objective Task.'
        db.releaseMiotsuObjectiveIssueDispatch(key, binding.issueId, intentId, message)
        return { ok: false, cancelled: false, reason: message }
      }
      if (leaseLost || !db.renewMiotsuObjectiveIssueDispatch(key, binding.issueId, intentId)) {
        const message = `Issue ${binding.issueId} lost its launch lease before starting.`
        db.releaseMiotsuObjectiveIssueDispatch(key, binding.issueId, intentId, message)
        return { ok: false, cancelled: false, reason: message }
      }
      let launched: Awaited<ReturnType<NonNullable<typeof launch>>>
      try {
        launched = await launch({
          ...checked.dispatch,
          maxConcurrentWorkers: capabilityLimit
        })
      } catch (error) {
        const message = `Issue ${binding.issueId} could not be launched: ${
          error instanceof Error ? error.message : String(error)
        }`
        // Release only this holder's token; a takeover keeps its own lease.
        db.releaseMiotsuObjectiveIssueDispatch(key, binding.issueId, intentId, message)
        return { ok: false, cancelled: false, reason: message }
      }
      if (!launched.ok) {
        const message = `Issue ${binding.issueId} could not be launched: ${launched.message}`
        db.releaseMiotsuObjectiveIssueDispatch(key, binding.issueId, intentId, message)
        return { ok: false, cancelled: false, reason: message }
      }
      // The adapter must have admitted the Task; a Dispatch without an admitted Task is a failure.
      const admitted = db.tasks.getTask(task.id)?.status === 'dispatched'
      if (!admitted) {
        const message = `Issue ${binding.issueId} was not admitted by the dispatch adapter.`
        db.releaseMiotsuObjectiveIssueDispatch(key, binding.issueId, intentId, message)
        return { ok: false, cancelled: false, reason: message }
      }
      if (
        !leaseLost &&
        db.completeMiotsuObjectiveIssueDispatch(key, binding.issueId, intentId, launched.dispatchId)
      ) {
        dispatched.push({ ...checked.dispatch, maxConcurrentWorkers: capabilityLimit })
        continue
      }
      // A takeover can reserve the slot while the stale holder's launch still wins the Task claim.
      // Adopt that admitted Dispatch instead of leaving it in flight and unowned.
      const owner =
        db.tasks.getTask(task.id)?.status === 'dispatched'
          ? db.dispatches.getDispatchContext(task.id)
          : undefined
      const current = db.getMiotsuObjectiveIssueBinding(key, binding.issueId)
      if (
        owner?.id === launched.dispatchId &&
        (current === null ||
          current.dispatchId === null ||
          current.dispatchId.startsWith('pending:'))
      ) {
        db.setMiotsuObjectiveIssueDispatch(key, binding.issueId, launched.dispatchId)
        dispatched.push({ ...checked.dispatch, maxConcurrentWorkers: capabilityLimit })
        continue
      }
      return {
        ok: false,
        cancelled: false,
        reason: `Issue ${binding.issueId} lost its launch lease while starting.`
      }
    } finally {
      clearInterval(heartbeat)
    }
  }
  return { ok: true, tasks: dispatched }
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
