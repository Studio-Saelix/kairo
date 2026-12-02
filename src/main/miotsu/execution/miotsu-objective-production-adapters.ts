import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type {
  MiotsuObjectiveExecutionPorts,
  MiotsuObjectiveDispatchResult
} from './miotsu-objective-execution-ports'
import type { MiotsuObjectiveTaskDispatch } from '../../../shared/miotsu/miotsu-objective-types'
import { startLocalWorker } from '../../runtime/rpc/methods/orchestration/worker/start/local-worker-start'
import { redactMiotsuSecretText } from '../../../shared/miotsu/miotsu-secret-redaction'
import { probeObjectiveIssue } from './miotsu-objective-github-observation'
import { mergeObjectivePullRequest } from './miotsu-objective-github-merge'
import { resolveObjectiveWorkspace } from './miotsu-objective-workspace'

/**
 * The real adapters. They use the orchestration worker-start placement path, the GitHub
 * integration's head-conditional merge and the objective's own workspace; no parallel launcher.
 */
export function createMiotsuObjectiveExecutionPorts(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb
): MiotsuObjectiveExecutionPorts {
  return {
    dispatch: (task) => dispatchObjectiveTask(runtime, db, task),
    probe: (input) => probeObjectiveIssue(runtime, db, input),
    merge: (request) => mergeObjectivePullRequest(runtime, request)
  }
}

async function dispatchObjectiveTask(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  task: MiotsuObjectiveTaskDispatch
): Promise<MiotsuObjectiveDispatchResult> {
  const workspace = await resolveObjectiveWorkspace(runtime, task.branch)
  if (workspace === null) {
    return {
      ok: false,
      code: 'unsupported_capability',
      message: `no workspace has the claimed branch ${task.branch}; dispatch cannot select the repository.`
    }
  }
  const agent = runtime.getClientSettings().defaultTuiAgent
  if (agent === null || agent.length === 0) {
    return {
      ok: false,
      code: 'unsupported_capability',
      message: 'no default agent is configured, so the agent worker class cannot be launched.'
    }
  }
  const run = db.getRun(task.runId)
  const existingTask = db.getTask(task.taskId)
  if (run === undefined || existingTask === undefined) {
    return {
      ok: false,
      code: 'not_admitted',
      message: `Task ${task.taskId} or Run ${task.runId} is not in the orchestration store.`
    }
  }
  const params = {
    task: task.taskId,
    run: task.runId,
    from: `objective:${task.runId}`,
    worktree: `id:${workspace.id}`,
    agent,
    timeoutMs: Math.min(task.timeoutSeconds * 1000, 24 * 60 * 60 * 1000)
  }
  const mode = {
    mode: 'terminal' as const,
    preferred: 'terminal' as const,
    reason: 'requested' as const,
    detail: 'The objective requested an agent worker; objective workers run in a terminal.'
  }
  try {
    const receipt = await startLocalWorker({
      params,
      runtime,
      db,
      bindRun: () => run,
      taskDeps: undefined,
      coordinator: null,
      existingTask,
      mode,
      parentPermission: undefined,
      objectiveSlotLimit: task.maxConcurrentWorkers
    })
    const started = readStartedWorker(receipt)
    if (started === null || started.state === 'failed') {
      return {
        ok: false,
        code: 'launch_failed',
        message: `worker-start ${started === null ? 'returned no dispatch' : 'failed'} for Task ${task.taskId}.`
      }
    }
    return { ok: true, dispatchId: started.dispatchId }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return {
      ok: false,
      code: 'launch_failed',
      message: redactMiotsuSecretText(`worker-start refused Task ${task.taskId}: ${detail}`)
    }
  }
}

function readStartedWorker(value: unknown): { dispatchId: string; state: string } | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: worker-start receipts are narrowed by the field reads below.
  const receipt = value as { dispatchId?: unknown; state?: unknown }
  return typeof receipt.dispatchId === 'string'
    ? {
        dispatchId: receipt.dispatchId,
        state: typeof receipt.state === 'string' ? receipt.state : 'unknown'
      }
    : null
}
