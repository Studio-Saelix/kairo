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
import { parseMiotsuObjectiveRunResult } from './miotsu-objective-result-model'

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
  const active = db.listTasks({ runId: association.runId, status: 'dispatched' }).length
  const capabilityLimit = Math.min(
    objective.constraints.maxConcurrentWorkers,
    objective.policy.maxConcurrentIssues
  )
  let slots = capabilityLimit - active
  const dispatched: MiotsuObjectiveTaskDispatch[] = []
  for (const task of ready) {
    if (slots <= 0) {
      break
    }
    const binding = bindingsByTask.get(task.id)
    if (binding === undefined) {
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
    if (ports.dispatch !== undefined) {
      await ports.dispatch(checked.dispatch)
    }
    dispatched.push(checked.dispatch)
    slots -= 1
  }
  return { ok: true, tasks: dispatched }
}

export function defaultObjectiveGateSnapshot(
  taskResult: string | null,
  binding: MiotsuObjectiveIssueBinding
): MiotsuObjectiveIssueGateSnapshot {
  let result: MiotsuObjectiveIssueGateSnapshot['result']
  if (taskResult !== null) {
    try {
      result = parseMiotsuObjectiveRunResult(JSON.parse(taskResult)) ?? undefined
    } catch {
      result = undefined
    }
  }
  return {
    issuePresent: true,
    issueIdentifier: result?.identifier ?? String(binding.issueId),
    repositoryState: 'clean',
    ...(result === undefined ? {} : { result })
  }
}
