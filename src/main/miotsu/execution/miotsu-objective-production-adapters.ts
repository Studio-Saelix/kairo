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
import { readOpenPullRequest } from './miotsu-objective-pull-request-observation'
import { syncObjectiveBranch } from './miotsu-objective-branch-sync'
import { retireObjectiveAttempt } from './miotsu-objective-attempt-retirement'
import { resolveObjectiveWorkspace } from './miotsu-objective-workspace'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { parseGitHubRemoteIdentity } from '../../github/repositories/github-remote-identity-parsing'
import { parseMiotsuRepositoryRef } from '../build/miotsu-build-repository-map'
import { isAbsolute, normalize } from 'node:path'
import { workerStartOptionsAgent } from '../../runtime/orchestration/workers/launch/worker-launch-observation'
import {
  agentCommandOverrideDetectionOptions,
  detectInstalledAgents
} from '../../preflight/installed-agent-detection'
import { pathAllowedByObjective } from './miotsu-objective-path-allowlist'
import {
  readObjectiveIssueText,
  type ObjectiveIssueTextResult
} from './miotsu-objective-issue-text'
import { objectiveTaskSpecWithIssueText } from './miotsu-objective-task-graph'
import {
  selectObjectiveReviewAgent,
  type ObjectiveReviewAgentSelection
} from './miotsu-objective-reviewer-selection'

export type ObjectiveExecutionAdapterOptions = Readonly<{
  readIssueText?: (task: MiotsuObjectiveTaskDispatch) => Promise<ObjectiveIssueTextResult>
}>

/**
 * The real adapters. They use the orchestration worker-start placement path, the GitHub
 * integration's head-conditional merge and the objective's own workspace; no parallel launcher.
 */
export function createMiotsuObjectiveExecutionPorts(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  options: ObjectiveExecutionAdapterOptions = {}
): MiotsuObjectiveExecutionPorts {
  const readIssueText = options.readIssueText ?? ((task) => readObjectiveIssueText(db, task))
  return {
    dispatch: (task) => dispatchObjectiveTask(runtime, db, task, readIssueText),
    probe: (input) => probeObjectiveIssue(runtime, db, input),
    merge: (request) => mergeObjectivePullRequest(runtime, request),
    syncBranch: (request) => syncObjectiveBranch(runtime, request),
    retireAttempt: (request) => retireObjectiveAttempt(runtime, request),
    findOpenPullRequest: async (request) => {
      const workspace = await resolveObjectiveWorkspace(runtime, request.branch)
      if (workspace === null) {
        return {
          ok: false,
          message: `no workspace has the claimed branch ${request.branch}.`
        }
      }
      try {
        return {
          ok: true,
          pullRequest: await readOpenPullRequest(workspace.path, request.repository, request.branch)
        }
      } catch (error) {
        return {
          ok: false,
          message: redactMiotsuSecretText(error instanceof Error ? error.message : String(error))
        }
      }
    }
  }
}

async function dispatchObjectiveTask(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  task: MiotsuObjectiveTaskDispatch,
  readIssueText: NonNullable<ObjectiveExecutionAdapterOptions['readIssueText']>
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
  const settings = runtime.getClientSettings()
  const implementationAgent =
    task.role === 'review'
      ? implementationAgentOf(db, task.reviewOfTaskId)
      : (settings.defaultTuiAgent ?? null)
  const reviewSelection =
    task.issueKind === 'code'
      ? await selectConfiguredReviewAgent(settings, implementationAgent)
      : null
  if (reviewSelection !== null && !reviewSelection.ok) {
    return { ok: false, code: 'unsupported_capability', message: reviewSelection.message }
  }
  const agent =
    task.role === 'review' && reviewSelection !== null ? reviewSelection.agent : implementationAgent
  if (agent === null || agent.length === 0) {
    return {
      ok: false,
      code: 'unsupported_capability',
      message: 'no default agent is configured, so the agent worker class cannot be launched.'
    }
  }
  if (task.role !== 'review') {
    const text = await readIssueText(task)
    if (!text.ok) {
      return { ok: false, code: 'unsupported_capability', message: text.message }
    }
    const brief = db.getTask(task.taskId)
    if (brief === undefined) {
      return {
        ok: false,
        code: 'not_admitted',
        message: `Task ${task.taskId} is not in the orchestration store.`
      }
    }
    db.setTaskSpec(task.taskId, objectiveTaskSpecWithIssueText(brief.spec, text.text))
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

/** The agent that implemented the change; a review must run under a different one. */
function implementationAgentOf(
  db: OrchestrationDb,
  implementationTaskId: string | undefined
): string | null {
  if (implementationTaskId === undefined) {
    return null
  }
  const dispatch = db.getDispatchContext(implementationTaskId)
  const options =
    dispatch === undefined ? undefined : db.getWorkerDispatch(dispatch.id)?.start_options
  return options === undefined ? null : workerStartOptionsAgent(options)
}

/** Refuses before dispatch when the configured reviewer cannot run, rather than after the work. */
async function selectConfiguredReviewAgent(
  settings: ReturnType<OrcaRuntimeService['getClientSettings']>,
  implementationAgent: string | null
): Promise<ObjectiveReviewAgentSelection> {
  const installed = await detectInstalledAgents(
    undefined,
    agentCommandOverrideDetectionOptions(settings.agentCmdOverrides)
  )
  return selectObjectiveReviewAgent({
    configured: settings.objectiveReviewerAgent,
    installed,
    disabled: settings.disabledTuiAgents ?? [],
    implementationAgent
  })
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
    const bound = parseMiotsuRepositoryRef(task.repository)
    const originMatches =
      identity !== null &&
      bound !== null &&
      `${identity.owner}/${identity.repo}`.toLowerCase() === bound.path &&
      (bound.host === null || identity.host === bound.host)
    if (!originMatches) {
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
