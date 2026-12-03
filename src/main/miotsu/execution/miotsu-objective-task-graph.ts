import type {
  MiotsuObjectiveDocument,
  MiotsuObjectiveNode,
  MiotsuObjectiveRecord
} from '../../../shared/miotsu/miotsu-objective-types'
import { miotsuObjectiveRepositoryForIssue } from '../../../shared/miotsu/miotsu-objective-scope'
import { canonicalJson } from './miotsu-objective-receipt-values'

export type MiotsuObjectivePlannedIssue = Readonly<{
  issueId: number
  issueKind: 'code' | 'non_code'
  node: MiotsuObjectiveNode
  repository: string
  baseBranch: string
  allowedPaths: readonly string[]
  taskTitle: string
  spec: string
  dependsOn: readonly number[]
}>

export type MiotsuObjectiveTaskPlan = Readonly<{
  issues: readonly MiotsuObjectivePlannedIssue[]
  byIssue: ReadonlyMap<number, MiotsuObjectivePlannedIssue>
}>

export type MiotsuObjectiveTaskPlanResult =
  | { ok: true; plan: MiotsuObjectiveTaskPlan }
  | {
      ok: false
      code:
        | 'objective_document_invalid'
        | 'objective_graph_cycle'
        | 'objective_issue_unmapped'
        | 'objective_prerequisite_missing'
        | 'objective_dependency_missing'
      message: string
    }

/**
 * Turns the embedded objective document into issue-level Tasks. The document is untrusted data:
 * the mapping, limits and acceptance criteria come from the record, never from a title or status.
 * REQ-205/REQ-235/REQ-236.
 */
export function planMiotsuObjectiveTasks(
  objective: MiotsuObjectiveRecord,
  branch: string
): MiotsuObjectiveTaskPlanResult {
  const document = objective.document
  const nodes = new Map(document.nodes.map((node) => [node.issueId, node]))
  const required = new Set(objective.requiredWork.map((entry) => entry.issueId))
  const approved = new Set(objective.approvedPrerequisites.map((entry) => entry.issueId))

  for (const issueId of approved) {
    if (!required.has(issueId)) {
      return fail(
        'objective_prerequisite_missing',
        `Approved prerequisite ${issueId} is not in requiredWork.`
      )
    }
  }

  const planned: MiotsuObjectivePlannedIssue[] = []
  for (const entry of objective.requiredWork) {
    // An approved prerequisite is required work even when the compiler omitted its node.
    const node =
      nodes.get(entry.issueId) ??
      (approved.has(entry.issueId) ? syntheticPrerequisite(entry.issueId) : undefined)
    if (node === undefined) {
      return fail('objective_document_invalid', `Required issue ${entry.issueId} has no node.`)
    }
    if (node.readiness === 'invalid') {
      return fail(
        'objective_document_invalid',
        `Issue ${entry.issueId} is invalid: ${node.invalidReason ?? 'the compiler refused it'}.`
      )
    }
    const repository = miotsuObjectiveRepositoryForIssue(objective, entry.issueId)
    if (repository === null) {
      return fail(
        'objective_issue_unmapped',
        `Required issue ${entry.issueId} is not mapped to a repository.`
      )
    }
    const dependencies: number[] = []
    for (const dependency of node.dependsOn) {
      if (dependency === entry.issueId) {
        return fail('objective_graph_cycle', `Issue ${entry.issueId} depends on itself.`)
      }
      if (required.has(dependency)) {
        dependencies.push(dependency)
        continue
      }
      const dependencyNode = nodes.get(dependency)
      if (dependencyNode === undefined) {
        return fail(
          'objective_dependency_missing',
          `Issue ${entry.issueId} depends on ${dependency}, which has no node.`
        )
      }
      if (dependencyNode.readiness !== 'completed' && dependencyNode.readiness !== 'canceled') {
        return fail(
          'objective_dependency_missing',
          `Issue ${entry.issueId} depends on ${dependency}, which is required but not in requiredWork.`
        )
      }
    }
    // Every target waits for every approved prerequisite; prerequisites never wait for each other.
    if (!approved.has(entry.issueId)) {
      for (const prerequisite of approved) {
        dependencies.push(prerequisite)
      }
    }
    const unique = [...new Set(dependencies)]
    // The gate and receipt judge both lists; the brief must not omit a criterion the worker is held to.
    const criteria = [
      ...new Set([
        ...(objective.acceptanceCriteria.find((item) => item.issueId === entry.issueId)?.criteria ??
          []),
        ...objective.verification.criteria
      ])
    ]
    planned.push({
      issueId: entry.issueId,
      issueKind: entry.issueKind,
      node,
      repository: repository.repositoryRef,
      baseBranch: repository.baseBranch,
      allowedPaths: repository.allowedPaths ?? [],
      taskTitle: node.title.trim().length > 0 ? node.title : node.identifier,
      spec: objectiveTaskSpec({
        objective,
        branch,
        issueId: entry.issueId,
        issueKind: entry.issueKind,
        identifier: node.identifier,
        issueTitle: node.title,
        repository: repository.repositoryRef,
        baseBranch: repository.baseBranch,
        allowedPaths: repository.allowedPaths ?? [],
        criteria
      }),
      dependsOn: unique
    })
  }

  const order = topologicalOrder(planned)
  if (order === null) {
    return fail('objective_graph_cycle', 'The objective graph contains a dependency cycle.')
  }
  return {
    ok: true,
    plan: {
      issues: order,
      byIssue: new Map(order.map((issue) => [issue.issueId, issue]))
    }
  }
}

function syntheticPrerequisite(issueId: number): MiotsuObjectiveNode {
  return {
    issueId,
    identifier: String(issueId),
    number: issueId,
    title: '',
    projectKey: '',
    stateType: 'unknown',
    statusName: '',
    role: 'prerequisite',
    readiness: 'ready',
    dependsOn: []
  }
}

function topologicalOrder(
  issues: readonly MiotsuObjectivePlannedIssue[]
): MiotsuObjectivePlannedIssue[] | null {
  const byIssue = new Map(issues.map((issue) => [issue.issueId, issue]))
  const visiting = new Set<number>()
  const visited = new Set<number>()
  const ordered: MiotsuObjectivePlannedIssue[] = []
  const visit = (issue: MiotsuObjectivePlannedIssue): boolean => {
    if (visited.has(issue.issueId)) {
      return true
    }
    if (visiting.has(issue.issueId)) {
      return false
    }
    visiting.add(issue.issueId)
    for (const dependency of issue.dependsOn) {
      const dependencyIssue = byIssue.get(dependency)
      if (dependencyIssue === undefined || !visit(dependencyIssue)) {
        return false
      }
    }
    visiting.delete(issue.issueId)
    visited.add(issue.issueId)
    ordered.push(issue)
    return true
  }
  for (const issue of issues) {
    if (!visit(issue)) {
      return null
    }
  }
  return ordered
}

/**
 * The implementation Task's brief. It carries everything the worker needs to act without asking:
 * the issue text the objective document owns, the objective's criteria and the delivery steps.
 * REQ-205/REQ-235/REQ-236.
 */
export function objectiveTaskSpec(input: {
  objective: MiotsuObjectiveRecord
  branch: string
  issueId: number
  issueKind: 'code' | 'non_code'
  identifier: string
  issueTitle: string
  issueDescription?: string
  repository: string
  baseBranch: string
  allowedPaths: readonly string[]
  criteria: readonly string[]
}): string {
  const paths =
    input.allowedPaths.length === 0
      ? 'No path allowlist is declared; change only this issue and its tests.'
      : `Change only files matching: ${input.allowedPaths.join(', ')}. Any change outside this allowlist fails the objective gate.`
  const description = input.issueDescription?.trim() ?? ''
  return [
    `Objective ${input.objective.objectiveId} revision ${input.objective.revision}, issue ${input.issueId} (${input.issueKind}).`,
    `Issue ${input.identifier}: ${input.issueTitle}`,
    ...(description.length === 0 ? [] : [`Issue description:\n${description}`]),
    `Repository ${input.repository}, base branch ${input.baseBranch}, work branch ${input.branch}.`,
    paths,
    `At most ${input.objective.policy.maxFilesChanged} changed files across the run.`,
    `Worker ${input.objective.constraints.workerClass}, model class ${input.objective.constraints.modelClass}, timeout ${input.objective.constraints.timeoutSeconds}s.`,
    input.criteria.length === 0
      ? 'No issue acceptance criteria were recorded.'
      : `Acceptance criteria:\n${input.criteria.map((criterion) => `- ${criterion}`).join('\n')}`,
    'Required steps:',
    '1. Implement the issue described above.',
    "2. Run the repository's tests and make them pass.",
    `3. Create the work branch ${input.branch} for this attempt and commit the change on it. Do not reuse a pull request opened by an earlier attempt.`,
    `4. Push ${input.branch} to origin.`,
    `5. Open a new pull request targeting ${input.baseBranch} with gh pr create for this attempt.`,
    '6. Report the pull request number and the head SHA in your worker_done summary.',
    'A worker_done without a pushed branch and an open pull request from this attempt is incomplete; the gate will refuse it.'
  ].join('\n')
}

/** Adds the issue text fetched at dispatch time so the brief is self-sufficient. */
export function objectiveTaskSpecWithIssueText(
  spec: string,
  input: Readonly<{ identifier: string; title: string; description: string }>
): string {
  const description =
    input.description.trim().length === 0
      ? 'No issue description was provided; read the issue before starting.'
      : input.description.trim()
  return [
    spec,
    `Issue text (Miotsu ${input.identifier}: ${input.title})`,
    `Issue description:\n${description}`
  ].join('\n')
}

function fail(
  code: Extract<MiotsuObjectiveTaskPlanResult, { ok: false }>['code'],
  message: string
): {
  ok: false
  code: Extract<MiotsuObjectiveTaskPlanResult, { ok: false }>['code']
  message: string
} {
  return { ok: false, code, message }
}

export function objectiveDocumentNodes(
  document: MiotsuObjectiveDocument
): Map<number, MiotsuObjectiveNode> {
  return new Map(document.nodes.map((node) => [node.issueId, node]))
}

/**
 * The scope an execution is allowed to widen beyond. Volatile compiler readiness is excluded:
 * readiness can change because the consumer's own work completed, and that is not an amendment.
 */
export function miotsuObjectiveScopeDigest(objective: MiotsuObjectiveRecord): string {
  return canonicalJson({
    graphVersion: objective.document.graphVersion,
    requiredWork: objective.requiredWork,
    acceptanceCriteria: objective.acceptanceCriteria,
    approvedPrerequisites: objective.approvedPrerequisites,
    repositories: objective.repositories,
    policy: objective.policy,
    verification: objective.verification,
    merge: objective.merge,
    constraints: objective.constraints,
    edges: objective.document.nodes
      .map((node) => ({ issueId: node.issueId, role: node.role, dependsOn: node.dependsOn }))
      .sort((left, right) => left.issueId - right.issueId)
  })
}
