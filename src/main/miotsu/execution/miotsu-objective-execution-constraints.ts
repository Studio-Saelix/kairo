import type {
  MiotsuObjectiveExecutionFailure,
  MiotsuObjectiveRecord,
  MiotsuObjectiveTaskDispatch
} from '../../../shared/miotsu/miotsu-objective-types'
import { isMiotsuWorkBranch } from '../../../shared/miotsu/miotsu-objective-scope'
import type { MiotsuObjectiveIssueBinding } from '../../../shared/miotsu/miotsu-objective-execution-types'
import { planMiotsuObjectiveTasks } from './miotsu-objective-task-graph'
import type { MiotsuObjectiveAdmissionRefusal } from '../../../shared/miotsu/miotsu-objective-scope'

export const UNSUPPORTED_ADMISSION_CODES: ReadonlySet<MiotsuObjectiveAdmissionRefusal> = new Set([
  'limit_unsupported',
  'worker_class_unsupported',
  'model_class_unsupported',
  'execution_target_unsupported',
  'timeout_unsupported',
  'merge_unsupported',
  'prerequisite_unsupported'
])

export type MiotsuObjectiveExecutionCapabilities = Readonly<{
  workerClasses: readonly ('agent' | 'human')[]
  modelClasses: readonly ('economy' | 'standard' | 'frontier')[]
  mergeMethods: readonly ('merge' | 'squash' | 'rebase')[]
  maxTimeoutSeconds: number
  /** A dispatcher that cannot enforce a constraint must be refused here, before any worker starts. */
  enforcements: Readonly<{
    workspaceSelection?: boolean
    repositorySelection?: boolean
    repositoryAllowlist: boolean
    baseBranch: boolean
    branchAncestry?: boolean
    allowedPaths: boolean
    changedFileLimit: boolean
    changedFileTotal?: boolean
    parallelism: boolean
    timeout: boolean
    workerClass: boolean
    modelClass: boolean
  }>
  /** Constraints enforced around the work rather than by a filesystem sandbox. */
  limitations?: readonly string[]
}>

export const KAIRO_OBJECTIVE_EXECUTION_CAPABILITIES: MiotsuObjectiveExecutionCapabilities = {
  workerClasses: ['agent'],
  // Kairo can only launch the configured agent default, which is the standard class.
  modelClasses: ['standard'],
  mergeMethods: ['merge', 'squash', 'rebase'],
  maxTimeoutSeconds: 86_400,
  enforcements: {
    workspaceSelection: true,
    repositorySelection: true,
    repositoryAllowlist: true,
    baseBranch: true,
    branchAncestry: true,
    allowedPaths: true,
    changedFileLimit: true,
    changedFileTotal: true,
    parallelism: true,
    timeout: true,
    workerClass: true,
    modelClass: true
  },
  limitations: [
    'Allowed paths and the file budget are constrained in the work instruction and the pre-launch workspace, then enforced on every observed head; they are not a filesystem sandbox.'
  ]
}

export type MiotsuObjectiveConstraintCheck =
  | { ok: true; dispatch: MiotsuObjectiveTaskDispatch }
  | MiotsuObjectiveExecutionFailure

/** Every unsupported constraint is refused before dispatch; nothing is silently narrowed. REQ-239. */
export function checkMiotsuObjectiveExecutable(
  objective: MiotsuObjectiveRecord,
  branch: string,
  capabilities: MiotsuObjectiveExecutionCapabilities = KAIRO_OBJECTIVE_EXECUTION_CAPABILITIES
): MiotsuObjectiveExecutionFailure | { ok: true } {
  const planned = planMiotsuObjectiveTasks(objective, branch)
  if (!planned.ok) {
    return { ok: false, code: 'unsupported_capability', message: planned.message }
  }
  for (const issue of planned.plan.issues) {
    const checked = checkMiotsuObjectiveDispatchConstraints(
      objective,
      {
        installationId: '',
        apiOrigin: '',
        account: '',
        objectiveId: objective.objectiveId,
        revision: objective.revision,
        issueId: issue.issueId,
        issueKind: issue.issueKind,
        runId: '',
        taskId: '',
        repository: issue.repository,
        baseBranch: issue.baseBranch,
        allowedPaths: issue.allowedPaths,
        dependsOn: issue.dependsOn,
        gateState: 'pending',
        paused: false,
        dispatchId: null,
        attempts: 0,
        reviewAttempts: 0,
        reviewFailures: 0,
        baseSha: null,
        conflictRecoveryAt: null,
        retirement: null,
        transition: null,
        lastError: null,
        createdAt: '',
        updatedAt: ''
      },
      branch,
      capabilities
    )
    if (!checked.ok) {
      return checked
    }
  }
  return { ok: true }
}

export function checkMiotsuObjectiveDispatchConstraints(
  objective: MiotsuObjectiveRecord,
  binding: MiotsuObjectiveIssueBinding,
  branch: string,
  capabilities: MiotsuObjectiveExecutionCapabilities = KAIRO_OBJECTIVE_EXECUTION_CAPABILITIES
): MiotsuObjectiveConstraintCheck {
  if (capabilities.enforcements.workspaceSelection === false) {
    return unsupported('The executor has no selected workspace for this objective.')
  }
  if (capabilities.enforcements.repositorySelection === false) {
    return unsupported('The executor cannot select the mapped repository.')
  }
  if (!capabilities.enforcements.repositoryAllowlist) {
    return unsupported('The executor cannot enforce the repository allowlist.')
  }
  if (!capabilities.enforcements.baseBranch) {
    return unsupported('The executor cannot enforce the objective base branch.')
  }
  if (capabilities.enforcements.branchAncestry === false) {
    return unsupported('The executor cannot verify the work branch descends from the base branch.')
  }
  if (!capabilities.enforcements.allowedPaths) {
    return unsupported('The executor cannot enforce the objective path allowlist.')
  }
  if (!capabilities.enforcements.changedFileLimit) {
    return unsupported('The executor cannot enforce the objective changed-file limit.')
  }
  if (capabilities.enforcements.changedFileTotal === false) {
    return unsupported('The executor cannot enforce the changed-file total across the objective.')
  }
  if (!capabilities.enforcements.parallelism) {
    return unsupported('The executor cannot enforce the objective parallelism limit.')
  }
  if (!capabilities.enforcements.timeout) {
    return unsupported('The executor cannot enforce the objective timeout.')
  }
  if (!capabilities.enforcements.workerClass) {
    return unsupported('The executor cannot enforce the objective worker class.')
  }
  if (!capabilities.enforcements.modelClass) {
    return unsupported('The executor cannot enforce the objective model class.')
  }
  if (!capabilities.workerClasses.includes(objective.constraints.workerClass)) {
    return unsupported(
      `This executor cannot dispatch the ${objective.constraints.workerClass} worker class.`
    )
  }
  if (!capabilities.modelClasses.includes(objective.constraints.modelClass)) {
    return unsupported(
      `This executor cannot dispatch the ${objective.constraints.modelClass} model class.`
    )
  }
  if (objective.constraints.timeoutSeconds > capabilities.maxTimeoutSeconds) {
    return unsupported('The objective timeout exceeds what this executor can enforce.')
  }
  if (!capabilities.mergeMethods.includes(objective.merge.method)) {
    return unsupported(`This executor cannot merge with the ${objective.merge.method} method.`)
  }
  if (binding.repository !== repositoryForIssue(objective, binding.issueId)) {
    return unsupported(`Issue ${binding.issueId} is not mapped to ${binding.repository}.`)
  }
  if (binding.baseBranch !== baseBranchForIssue(objective, binding.issueId)) {
    return unsupported(
      `Issue ${binding.issueId} is not mapped to base branch ${binding.baseBranch}.`
    )
  }
  if (!isMiotsuWorkBranch(branch, binding.baseBranch)) {
    return unsupported('The claimed branch is not a safe work branch for the mapped base branch.')
  }
  return {
    ok: true,
    dispatch: {
      runId: binding.runId,
      taskId: binding.taskId,
      issueId: binding.issueId,
      issueKind: binding.issueKind,
      repository: binding.repository,
      baseBranch: binding.baseBranch,
      branch,
      allowedPaths: binding.allowedPaths,
      maxFilesChanged: objective.policy.maxFilesChanged,
      timeoutSeconds: objective.constraints.timeoutSeconds,
      workerClass: objective.constraints.workerClass,
      modelClass: objective.constraints.modelClass,
      maxConcurrentWorkers: Math.min(
        objective.constraints.maxConcurrentWorkers,
        objective.policy.maxConcurrentIssues
      )
    }
  }
}

function repositoryForIssue(objective: MiotsuObjectiveRecord, issueId: number): string | null {
  return (
    objective.repositories.find((entry) => entry.issueIds.includes(issueId))?.repositoryRef ?? null
  )
}

function baseBranchForIssue(objective: MiotsuObjectiveRecord, issueId: number): string | null {
  return (
    objective.repositories.find((entry) => entry.issueIds.includes(issueId))?.baseBranch ?? null
  )
}

function unsupported(message: string): MiotsuObjectiveExecutionFailure {
  return { ok: false, code: 'unsupported_capability', message }
}
