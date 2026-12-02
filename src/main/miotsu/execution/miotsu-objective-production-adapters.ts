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
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { parseGitHubRemoteIdentity } from '../../github/repositories/github-remote-identity-parsing'
import { isAbsolute, normalize } from 'node:path'
import { workerStartOptionsAgent } from '../../runtime/orchestration/workers/launch/worker-launch-observation'
import {
  agentCommandOverrideDetectionOptions,
  detectInstalledAgents
} from '../../preflight/installed-agent-detection'
import { isTuiAgent } from '../../../shared/agent-launch/catalog/tui-agent-config'
import { pathAllowedByObjective } from './miotsu-objective-path-allowlist'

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
  if (task.workerClass !== 'agent' || task.modelClass !== 'standard') {
    return {
      ok: false,
      code: 'unsupported_capability',
      message: `Kairo cannot launch the ${task.workerClass}/${task.modelClass} worker here.`
    }
  }
  const agent =
    task.role === 'review'
      ? await selectReviewAgent(runtime, db, task.reviewOfTaskId)
      : runtime.getClientSettings().defaultTuiAgent
  if (agent === null || agent.length === 0) {
    return {
      ok: false,
      code: 'unsupported_capability',
      message:
        task.role === 'review'
          ? 'no installed agent differs from the implementation agent, so the review cannot be independent.'
          : 'no default agent is configured, so the agent worker class cannot be launched.'
    }
  }
  const environment = await verifyDispatchEnvironment(workspace.path, task)
  if (!environment.ok) {
    return { ok: false, code: 'unsupported_capability', message: environment.message }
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

/** A review must run under an agent other than the one that implemented the change. */
async function selectReviewAgent(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  implementationTaskId: string | undefined
): Promise<string | null> {
  if (implementationTaskId === undefined) {
    return null
  }
  const dispatch = db.getDispatchContext(implementationTaskId)
  const options =
    dispatch === undefined ? undefined : db.getWorkerDispatch(dispatch.id)?.start_options
  const implementationAgent = options === undefined ? null : workerStartOptionsAgent(options)
  const settings = runtime.getClientSettings()
  const installed = await detectInstalledAgents(
    undefined,
    agentCommandOverrideDetectionOptions(settings.agentCmdOverrides)
  )
  const disabled = new Set(settings.disabledTuiAgents ?? [])
  return (
    installed.find(
      (candidate): candidate is string =>
        isTuiAgent(candidate) && candidate !== implementationAgent && !disabled.has(candidate)
    ) ?? null
  )
}

/**
 * The launch must be in the bound repository, on the claimed branch, descended from the pinned
 * base and limited to relative allowed paths; otherwise it refuses before any worker starts.
 */
async function verifyDispatchEnvironment(
  repoPath: string,
  task: MiotsuObjectiveTaskDispatch
): Promise<{ ok: true } | { ok: false; message: string }> {
  for (const allowedPath of task.allowedPaths) {
    const normalized = normalize(allowedPath)
    if (
      allowedPath.length === 0 ||
      isAbsolute(allowedPath) ||
      normalized === '..' ||
      normalized.startsWith(`..${'/'}`)
    ) {
      return {
        ok: false,
        message: `Allowed path ${allowedPath} escapes the workspace; the objective cannot be enforced.`
      }
    }
  }
  try {
    if (task.allowedPaths.length > 0) {
      const status = await gitExecFileAsync(['status', '--porcelain'], { cwd: repoPath })
      const outside = status.stdout
        .split('\n')
        .map((line) => line.slice(3).trim())
        .filter((file) => file.length > 0 && !pathAllowedByObjective(file, task.allowedPaths))
      if (outside.length > 0) {
        return {
          ok: false,
          message: `The workspace already changes ${outside.slice(0, 5).join(', ')}, outside the objective's allowed paths.`
        }
      }
    }
    const remote = await gitExecFileAsync(['remote', 'get-url', 'origin'], { cwd: repoPath })
    const identity = parseGitHubRemoteIdentity(remote.stdout)
    if (
      identity === null ||
      `${identity.owner}/${identity.repo}`.toLowerCase() !== task.repository.toLowerCase()
    ) {
      return {
        ok: false,
        message: `The workspace origin does not name the bound repository ${task.repository}.`
      }
    }
    const branch = await gitExecFileAsync(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repoPath })
    if (branch.stdout.trim() !== task.branch) {
      return {
        ok: false,
        message: `The workspace is on ${branch.stdout.trim()}, not the claimed branch ${task.branch}.`
      }
    }
    const base = await gitExecFileAsync(['rev-parse', '--verify', `${task.baseBranch}^{commit}`], {
      cwd: repoPath
    })
    await gitExecFileAsync(['merge-base', '--is-ancestor', base.stdout.trim(), 'HEAD'], {
      cwd: repoPath
    })
  } catch (error) {
    return {
      ok: false,
      message: redactMiotsuSecretText(
        `The workspace cannot prove the bound repository, branch and ancestry: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
    }
  }
  return { ok: true }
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
