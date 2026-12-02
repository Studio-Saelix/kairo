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

export type MiotsuObjectiveDispatchOutcome =
  | { ok: true; tasks: MiotsuObjectiveTaskDispatch[] }
  | { ok: false; cancelled: boolean }

export async function dispatchReadyObjectiveTasks(
  db: OrchestrationDb,
  ports: MiotsuObjectiveExecutionPorts,
  association: MiotsuObjectiveRunAssociation,
  objective: MiotsuObjectiveRecord,
  snapshot: MiotsuObjectiveExecutionSnapshot,
  pause: (reason: string, actionKey: string) => void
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
    issueIdentifier: String(binding.issueId),
    repositoryState: 'unavailable',
    observationError: reason
  }
}
