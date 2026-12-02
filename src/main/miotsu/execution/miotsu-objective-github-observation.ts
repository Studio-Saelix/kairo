import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type {
  MiotsuObjectiveIssueBinding,
  MiotsuObjectiveObservedEvidence,
  MiotsuObjectiveObservedTest,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation
} from '../../../shared/miotsu/miotsu-objective-types'
import type { MiotsuObjectiveExecutionPorts } from './miotsu-objective-execution-ports'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { readIndependentObjectiveReview } from './miotsu-objective-review-provenance'
import { redactMiotsuSecretText } from '../../../shared/miotsu/miotsu-secret-redaction'
import { resolveObjectiveWorkspace } from './miotsu-objective-workspace'
import {
  readPullRequestChecks,
  readRepositoryState,
  runRepositoryChecks
} from './miotsu-objective-github-repository'

/** Observes the issue's Task from the pinned repository, CI, the repository's own commands and review. */
export async function probeObjectiveIssue(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  input: {
    association: MiotsuObjectiveRunAssociation
    objective: MiotsuObjectiveRecord
    binding: MiotsuObjectiveIssueBinding
    taskResult: string | null
  }
): Promise<Awaited<ReturnType<NonNullable<MiotsuObjectiveExecutionPorts['probe']>>>> {
  const { association, objective, binding } = input
  const workspace = await resolveObjectiveWorkspace(runtime, association.branch)
  if (workspace === null) {
    return observationError(
      binding,
      `probe unavailable: no workspace has the claimed branch ${association.branch}.`
    )
  }
  let pulledRequest: PullRequestObservation
  try {
    pulledRequest = await readPullRequest(workspace.path, binding.repository, association.branch)
  } catch (error) {
    return observationError(
      binding,
      `github unavailable: the pull request for ${binding.repository} ${association.branch} could not be read (${describe(error)}).`
    )
  }
  if (pulledRequest.headSha.length === 0) {
    return observationError(
      binding,
      `pull request unavailable: no pull request names head ${association.branch} in ${binding.repository}.`
    )
  }
  let repository
  try {
    repository = await readRepositoryState(
      workspace.path,
      binding.baseBranch,
      pulledRequest.headSha
    )
  } catch (error) {
    return observationError(
      binding,
      `repository unavailable: the local checkout could not be read (${describe(error)}).`
    )
  }
  let checks
  try {
    checks = await readPullRequestChecks(
      workspace.path,
      binding.repository,
      pulledRequest.number,
      pulledRequest.headSha
    )
  } catch (error) {
    return observationError(
      binding,
      `checks unavailable: CI checks for pull request ${pulledRequest.number} could not be read (${describe(error)}).`
    )
  }
  const tests = await runRepositoryChecks(workspace.path, pulledRequest.headSha)
  const review = readIndependentObjectiveReview(db, {
    runId: association.runId,
    implementationTaskId: binding.taskId,
    implementationHeadSha: pulledRequest.headSha
  })
  if (!review.ok) {
    return observationError(binding, review.message)
  }
  const evidence: MiotsuObjectiveObservedEvidence = {
    observedAt: new Date().toISOString(),
    issue: { present: true, identifier: String(binding.issueId), state: 'open' },
    repository: {
      state: repository.state,
      baseBranch: binding.baseBranch,
      ...(repository.baseSha === null ? {} : { baseSha: repository.baseSha }),
      headSha: pulledRequest.headSha
    },
    implementation: {
      branch: association.branch,
      headSha: pulledRequest.headSha,
      changedFiles: repository.changedFiles,
      prRefs: [
        {
          url: pulledRequest.url,
          number: pulledRequest.number,
          headSha: pulledRequest.headSha
        }
      ]
    },
    checks,
    tests,
    review: review.review,
    criteria: objectiveCriteria(objective, binding.issueId, tests, review.review.verdict),
    limitations: [
      `Models: ${objective.constraints.modelClass} is launched through the configured agent default.`
    ]
  }
  return {
    issuePresent: true,
    issueIdentifier: String(binding.issueId),
    repositoryState: repository.state,
    headSha: pulledRequest.headSha,
    evidence
  }
}

type PullRequestObservation = Readonly<{
  number: number
  url: string
  headSha: string
  baseBranch: string
}>

async function readPullRequest(
  repoPath: string,
  repository: string,
  branch: string
): Promise<PullRequestObservation> {
  const { stdout } = await ghExecFileAsync(
    [
      'pr',
      'list',
      '--repo',
      repository,
      '--head',
      branch,
      '--state',
      'all',
      '--limit',
      '20',
      '--json',
      'number,url,headRefOid,baseRefName,state,isDraft,mergeable'
    ],
    { cwd: repoPath, idempotent: true }
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the JSON shape is validated field by field below.
  const rows = JSON.parse(stdout) as unknown
  if (!Array.isArray(rows)) {
    throw new Error('invalid pull request list response')
  }
  const candidates = rows.filter(
    (
      row
    ): row is {
      number: number
      url: string
      headRefOid: string
      baseRefName: string
      state: string
    } =>
      typeof row === 'object' &&
      row !== null &&
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check and read below inspect the same JSON field.
      typeof (row as { number?: unknown }).number === 'number' &&
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check and read below inspect the same JSON field.
      typeof (row as { url?: unknown }).url === 'string' &&
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check and read below inspect the same JSON field.
      typeof (row as { headRefOid?: unknown }).headRefOid === 'string' &&
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check and read below inspect the same JSON field.
      typeof (row as { baseRefName?: unknown }).baseRefName === 'string'
  )
  const open = candidates.find((row) => row.state === 'OPEN') ?? candidates[0]
  return open === undefined
    ? { number: 0, url: '', headSha: '', baseBranch: '' }
    : {
        number: open.number,
        url: open.url,
        headSha: open.headRefOid,
        baseBranch: open.baseRefName
      }
}

function objectiveCriteria(
  objective: MiotsuObjectiveRecord,
  issueId: number,
  tests: readonly MiotsuObjectiveObservedTest[],
  verdict: string
): MiotsuObjectiveObservedEvidence['criteria'] {
  const verified =
    tests.length > 0 &&
    tests.every((test) => test.status === 'passed') &&
    verdict !== 'changes_requested'
  const required = [
    ...(objective.acceptanceCriteria.find((entry) => entry.issueId === issueId)?.criteria ?? []),
    ...objective.verification.criteria
  ]
  return [...new Set(required)].map((criterion) => ({
    criterion,
    verified,
    ...(verified ? {} : { note: 'The observed checks or review did not verify this criterion.' })
  }))
}

function observationError(binding: MiotsuObjectiveIssueBinding, message: string) {
  return {
    issuePresent: true,
    issueIdentifier: String(binding.issueId),
    repositoryState: 'unavailable' as const,
    observationError: redactMiotsuSecretText(message)
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
