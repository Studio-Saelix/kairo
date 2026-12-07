import type {
  MiotsuObjectiveExecutionTarget,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRepository
} from './miotsu-objective-types'
import { matchesRepositoryGlob, normalizeRepositoryPath } from './miotsu-objective-path-scope'
import { isMiotsuWorkBranch } from './miotsu-objective-branch-scope'

export { isMiotsuWorkBranch } from './miotsu-objective-branch-scope'

export { matchesRepositoryGlob } from './miotsu-objective-path-scope'

/** Kairo's own hard ceilings. An objective above one is refused, never narrowed silently. */
export const KAIRO_EXECUTION_MAX_CONCURRENT_ISSUES = 8
export const KAIRO_EXECUTION_MAX_CONCURRENT_WORKERS = 8
export const KAIRO_EXECUTION_MAX_FILES_CHANGED = 500
export const KAIRO_EXECUTION_MAX_TIMEOUT_SECONDS = 86_400
export const KAIRO_EXECUTION_SUPPORTED_TARGETS: readonly MiotsuObjectiveExecutionTarget[] = [
  'interactive'
]
export const KAIRO_EXECUTION_SUPPORTED_MODEL_CLASSES: readonly MiotsuObjectiveRecord['constraints']['modelClass'][] =
  ['economy', 'standard', 'frontier']

export type MiotsuObjectiveAdmissionRefusal =
  | 'objective_invalid'
  | 'repository_scope'
  | 'repository_duplicate'
  | 'repository_unmapped'
  | 'issue_mapping'
  | 'path_invalid'
  | 'limit_unsupported'
  | 'worker_class_unsupported'
  | 'model_class_unsupported'
  | 'execution_target_unsupported'
  | 'timeout_unsupported'
  | 'merge_unsupported'
  | 'prerequisite_unsupported'
  | 'branch_invalid'

export type MiotsuObjectiveAdmissionOptions = Readonly<{
  branch?: string
  repository?: string
}>

export type MiotsuObjectiveAdmission =
  | {
      ok: true
      executionTarget: MiotsuObjectiveExecutionTarget
      mayMerge: boolean
      repository: MiotsuObjectiveRepository
      repositories: readonly MiotsuObjectiveRepository[]
    }
  | { ok: false; code: MiotsuObjectiveAdmissionRefusal; message: string }

/**
 * Local enforcement of the objective's repository allowlist, issue mapping and hard limits.
 * Payload or issue text cannot widen these; the check runs before any claim. REQ-229/REQ-236/REQ-237.
 */
export function admitMiotsuObjective(
  objective: MiotsuObjectiveRecord,
  requestedTarget?: MiotsuObjectiveExecutionTarget,
  options: MiotsuObjectiveAdmissionOptions = {}
): MiotsuObjectiveAdmission {
  if (objective.repositories.length === 0) {
    return refuse('objective_invalid', 'The objective has no repository mapping.')
  }
  if (objective.policy.allowAdditionalRepositories !== false) {
    return refuse(
      'repository_scope',
      'The objective asks Kairo to widen its repository allowlist, which v1 forbids.'
    )
  }
  if (objective.policy.repositoryScope === 'single' && objective.repositories.length !== 1) {
    return refuse('repository_scope', 'repositoryScope single requires exactly one repository.')
  }
  const repositoryRefs = new Set<string>()
  for (const repository of objective.repositories) {
    if (repositoryRefs.has(repository.repositoryRef)) {
      return refuse(
        'repository_duplicate',
        `Repository ${repository.repositoryRef} is mapped twice.`
      )
    }
    repositoryRefs.add(repository.repositoryRef)
    for (const path of repository.allowedPaths ?? []) {
      if (normalizeRepositoryPath(path, { allowGlob: true }) === null) {
        return refuse(
          'path_invalid',
          `Allowed path ${path} is not a repository-relative glob Kairo can enforce.`
        )
      }
    }
  }

  const mapped = new Map<number, MiotsuObjectiveRepository>()
  for (const repository of objective.repositories) {
    for (const issueId of repository.issueIds) {
      if (mapped.has(issueId)) {
        return refuse('issue_mapping', `Issue ${issueId} is mapped to more than one repository.`)
      }
      mapped.set(issueId, repository)
    }
  }
  const requiredIssues = new Set(objective.requiredWork.map((entry) => entry.issueId))
  for (const entry of objective.requiredWork) {
    if (!mapped.has(entry.issueId)) {
      return refuse(
        'issue_mapping',
        `Required issue ${entry.issueId} is not in the objective's repository mapping.`
      )
    }
  }
  for (const prerequisite of objective.approvedPrerequisites) {
    if (!mapped.has(prerequisite.issueId)) {
      return refuse(
        'issue_mapping',
        `Approved prerequisite ${prerequisite.issueId} is not in the repository mapping.`
      )
    }
  }
  if (requiredIssues.size !== objective.requiredWork.length) {
    return refuse('objective_invalid', 'requiredWork names an issue twice.')
  }
  if (
    objective.policy.maxConcurrentIssues > KAIRO_EXECUTION_MAX_CONCURRENT_ISSUES ||
    objective.constraints.maxConcurrentWorkers > KAIRO_EXECUTION_MAX_CONCURRENT_WORKERS
  ) {
    return refuse(
      'limit_unsupported',
      'The objective asks for more concurrency than this Kairo build can enforce.'
    )
  }
  if (objective.policy.maxFilesChanged > KAIRO_EXECUTION_MAX_FILES_CHANGED) {
    return refuse(
      'limit_unsupported',
      'The objective allows more changed files than this Kairo build can enforce.'
    )
  }
  if (objective.constraints.workerClass !== 'agent') {
    return refuse(
      'worker_class_unsupported',
      'This objective requires a human worker; Kairo executes with agent workers.'
    )
  }
  if (!KAIRO_EXECUTION_SUPPORTED_MODEL_CLASSES.includes(objective.constraints.modelClass)) {
    return refuse(
      'model_class_unsupported',
      `Kairo cannot map the ${objective.constraints.modelClass} model class to its agents.`
    )
  }
  if (objective.constraints.timeoutSeconds > KAIRO_EXECUTION_MAX_TIMEOUT_SECONDS) {
    return refuse(
      'timeout_unsupported',
      'The objective timeout is longer than this Kairo build can track.'
    )
  }
  if (objective.merge.requireReview !== true) {
    return refuse('objective_invalid', 'The objective does not require a review before merge.')
  }
  const repository = selectRepositoryForClaim(objective, options.repository)
  if (!repository.ok) {
    return repository
  }
  if (
    options.branch !== undefined &&
    !isMiotsuWorkBranch(options.branch, repository.repository.baseBranch)
  ) {
    return refuse(
      'branch_invalid',
      `Branch ${options.branch} is not a safe work branch derived from ${repository.repository.baseBranch}.`
    )
  }
  const target = resolveExecutionTarget(objective, requestedTarget)
  if (!target.ok) {
    return target
  }
  return {
    ok: true,
    executionTarget: target.executionTarget,
    mayMerge: objective.merge.authorized,
    repository: repository.repository,
    repositories: objective.repositories
  }
}

function selectRepositoryForClaim(
  objective: MiotsuObjectiveRecord,
  requested: string | undefined
):
  | { ok: true; repository: MiotsuObjectiveRepository }
  | { ok: false; code: MiotsuObjectiveAdmissionRefusal; message: string } {
  if (requested !== undefined) {
    const repository = objective.repositories.find(
      (entry) => repositoryRefPath(entry.repositoryRef) === repositoryRefPath(requested)
    )
    if (repository === undefined) {
      return refuse(
        'repository_unmapped',
        `Repository ${requested} is not in the objective's mapping.`
      )
    }
    return { ok: true, repository }
  }
  if (objective.repositories.length === 1) {
    return { ok: true, repository: objective.repositories[0] }
  }
  return refuse(
    'repository_scope',
    'This objective maps several repositories; name the repository this claim works in.'
  )
}

export function resolveExecutionTarget(
  objective: MiotsuObjectiveRecord,
  requestedTarget?: MiotsuObjectiveExecutionTarget
):
  | { ok: true; executionTarget: MiotsuObjectiveExecutionTarget }
  | { ok: false; code: 'execution_target_unsupported'; message: string } {
  const required = objective.executionTarget.requested
  if (required !== 'any' && requestedTarget !== undefined && requestedTarget !== required) {
    return {
      ok: false,
      code: 'execution_target_unsupported',
      message: `Miotsu requested the ${required} target; a local choice cannot replace it.`
    }
  }
  const requested: MiotsuObjectiveExecutionTarget =
    required === 'any' ? (requestedTarget ?? 'interactive') : required
  if (!KAIRO_EXECUTION_SUPPORTED_TARGETS.includes(requested)) {
    return {
      ok: false,
      code: 'execution_target_unsupported',
      message: `Kairo cannot serve the ${requested} execution target; it supports interactive.`
    }
  }
  return { ok: true, executionTarget: requested }
}

export function miotsuObjectiveRepositoryForIssue(
  objective: MiotsuObjectiveRecord,
  issueId: number
): MiotsuObjectiveRepository | null {
  return objective.repositories.find((repository) => repository.issueIds.includes(issueId)) ?? null
}

export function miotsuObjectiveAllowsRepository(
  objective: MiotsuObjectiveRecord,
  repositoryRef: string
): boolean {
  return objective.repositories.some((repository) => repository.repositoryRef === repositoryRef)
}

/** A file is allowed only inside the mapping entry with a matching path glob, when one is set. */
export function miotsuObjectiveAllowsPath(
  objective: MiotsuObjectiveRecord,
  repositoryRef: string,
  filePath: string
): boolean {
  const repository = objective.repositories.find((entry) => entry.repositoryRef === repositoryRef)
  if (repository === undefined) {
    return false
  }
  const normalized = normalizeRepositoryPath(filePath, { allowGlob: false })
  if (normalized === null) {
    return false
  }
  const patterns = repository.allowedPaths
  if (patterns === undefined || patterns.length === 0) {
    return true
  }
  return patterns.some((pattern) => matchesRepositoryGlob(pattern, normalized))
}

/** host/owner/name and owner/name name the same objective repository at home. */
function repositoryRefPath(value: string): string {
  const parts = value
    .trim()
    .toLowerCase()
    .replace(/\.git$/i, '')
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .filter(Boolean)
  while (parts.length > 2 && parts[0]?.includes('.')) {
    parts.shift()
  }
  return parts.join('/')
}

function refuse(
  code: MiotsuObjectiveAdmissionRefusal,
  message: string
): { ok: false; code: MiotsuObjectiveAdmissionRefusal; message: string } {
  return { ok: false, code, message }
}
