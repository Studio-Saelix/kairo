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

export async function dispatchReadyObjectiveTasks(
  db: OrchestrationDb,
  ports: MiotsuObjectiveExecutionPorts,
  association: MiotsuObjectiveRunAssociation,
  objective: MiotsuObjectiveRecord,
  snapshot: MiotsuObjectiveExecutionSnapshot,
  pause: (reason: string, actionKey: string) => void
): Promise<{ ok: true; tasks: MiotsuObjectiveTaskDispatch[] } | { ok: false }> {
  const bindingsByTask = new Map(snapshot.bindings.map((binding) => [binding.taskId, binding]))
  const ready = db
    .listTasks({ runId: association.runId, ready: true })
    .filter((task) => bindingsByTask.has(task.id))
  if (ready.length > 0 && ports.dispatch === undefined) {
    const message = 'No launch adapter can start an objective Task; nothing is dispatched.'
    pause(message, 'dispatch_adapter_missing')
    await ports.reportUnsupported?.({
      association,
      objective,
      message: `unsupported_capability: ${message}`
    })
    return { ok: false }
  }
  const capabilityLimit = Math.min(
    objective.constraints.maxConcurrentWorkers,
    objective.policy.maxConcurrentIssues
  )
  const dispatched: MiotsuObjectiveTaskDispatch[] = []
  for (const task of ready) {
    // Re-read the run's occupied slots for every Task so an awaited launch never over-reserves.
    const active = db.listTasks({ runId: association.runId, status: 'dispatched' }).length
    if (active >= capabilityLimit) {
      break
    }
    const binding = bindingsByTask.get(task.id)
    if (binding === undefined || binding.paused) {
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
      return { ok: false }
    }
    const launch = ports.dispatch
    if (launch === undefined) {
      return { ok: false }
    }
    await launch(checked.dispatch)
    // A launch that did not atomically admit the Task is not a dispatch.
    if (db.getTask(task.id)?.status !== 'dispatched') {
      const message = `Issue ${binding.issueId} was not admitted by the dispatch adapter.`
      pause(message, `dispatch_not_admitted:${binding.issueId}`)
      await ports.reportUnsupported?.({
        association,
        objective,
        message: `unsupported_capability: ${message}`
      })
      return { ok: false }
    }
    dispatched.push(checked.dispatch)
  }
  return { ok: true, tasks: dispatched }
}

/** A missing observer blocks completion; it never falls back to the worker's task result. */
export function unobservedObjectiveGateSnapshot(
  binding: MiotsuObjectiveIssueBinding
): MiotsuObjectiveIssueGateSnapshot {
  return {
    issuePresent: true,
    issueIdentifier: String(binding.issueId),
    repositoryState: 'unavailable',
    observationError: `No independent evidence source observed issue ${binding.issueId}.`
  }
}
