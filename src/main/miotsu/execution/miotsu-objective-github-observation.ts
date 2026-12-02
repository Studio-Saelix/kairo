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
import { readObjectiveReviewForProbe } from './miotsu-objective-review-provenance'
import { redactMiotsuSecretText } from '../../../shared/miotsu/miotsu-secret-redaction'
import { resolveObjectiveWorkspace } from './miotsu-objective-workspace'
import { getMiotsuIssueService } from '../issues/miotsu-issue-service'
import {
  readObservedRepositoryState,
  readPullRequestChecks,
  runRepositoryChecks
} from './miotsu-objective-github-repository'
import { objectiveDiffViolation } from './miotsu-objective-path-allowlist'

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
    pulledRequest = await readPullRequest(
      workspace.path,
      binding.repository,
      association.branch,
      binding.baseBranch
    )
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
  const issue = await readObservedIssue(association, binding.issueId)
  if (!issue.ok) {
    return observationError(binding, issue.message)
  }
  let repository
  try {
    repository = await readObservedRepositoryState(
      workspace.path,
      binding.repository,
      pulledRequest.number,
      binding.baseBranch,
      pulledRequest.headSha
    )
  } catch (error) {
    return observationError(
      binding,
      `repository unavailable: the pinned provider diff could not be read (${describe(error)}).`
    )
  }
  const violation = objectiveDiffViolation(
    repository.changedFiles,
    binding.allowedPaths,
    objective.policy.maxFilesChanged
  )
  if (violation !== null) {
    return observationError(binding, violation)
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
  if (!tests.ok) {
    return observationError(binding, `repository unavailable: ${tests.message}`)
  }
  const review = readObjectiveReviewForProbe(db, {
    runId: association.runId,
    implementationTaskId: binding.taskId,
    implementationHeadSha: pulledRequest.headSha,
    attempt: binding.attempts
  })
  if (!review.ok) {
    return observationError(binding, review.message)
  }
  const evidence: MiotsuObjectiveObservedEvidence = {
    observedAt: new Date().toISOString(),
    issue: {
      present: true,
      identifier: issue.issue.identifier,
      state: issue.issue.state
    },
    repository: {
      state: repository.state,
      baseBranch: pulledRequest.baseBranch,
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
          headSha: pulledRequest.headSha,
          state: pulledRequest.state
        }
      ]
    },
    checks,
    tests: tests.tests,
    review: review.review,
    criteria: objectiveCriteria(objective, binding.issueId, tests.tests),
    limitations: [
      `Models: ${objective.constraints.modelClass} is launched through the configured agent default.`,
      'Allowed paths are constrained by the work instruction and the pre-launch workspace, and enforced on every observed diff; Kairo does not sandbox filesystem writes while the worker runs.'
    ]
  }
  return {
    issuePresent: true,
    issueIdentifier: issue.issue.identifier,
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
  state: 'open' | 'merged' | 'closed' | 'draft' | 'unknown'
}>

async function readPullRequest(
  repoPath: string,
  repository: string,
  branch: string,
  baseBranch: string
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
  // Only the pinned target branch can satisfy the objective's base constraint.
  const matching = candidates.filter((row) => row.baseRefName === baseBranch)
  const open = matching.find((row) => row.state === 'OPEN') ?? matching[0]
  return open === undefined
    ? { number: 0, url: '', headSha: '', baseBranch: '', state: 'unknown' }
    : {
        number: open.number,
        url: open.url,
        headSha: open.headRefOid,
        baseBranch: open.baseRefName,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: gh reports one of these pull request states.
        state: pullRequestState(open.state)
      }
}

function pullRequestState(state: string): PullRequestObservation['state'] {
  switch (state.toUpperCase()) {
    case 'OPEN':
      return 'open'
    case 'MERGED':
      return 'merged'
    case 'CLOSED':
      return 'closed'
    case 'DRAFT':
      return 'draft'
    default:
      return 'unknown'
  }
}

/**
 * Criteria are not implied by a green test run. A criterion counts only when a passed command
 * names it; anything else is reported unverified.
 */
function objectiveCriteria(
  objective: MiotsuObjectiveRecord,
  issueId: number,
  tests: readonly MiotsuObjectiveObservedTest[]
): MiotsuObjectiveObservedEvidence['criteria'] {
  const required = [
    ...(objective.acceptanceCriteria.find((entry) => entry.issueId === issueId)?.criteria ?? []),
    ...objective.verification.criteria
  ]
  return [...new Set(required)].map((criterion) => {
    const verified = tests.some(
      (test) =>
        test.status === 'passed' &&
        (test.command === criterion || test.command.toLowerCase().includes(criterion.toLowerCase()))
    )
    return {
      criterion,
      verified,
      ...(verified ? {} : { note: 'No observed command reported this criterion.' })
    }
  })
}

type ObservedIssue = Readonly<{
  identifier: string
  state: 'open' | 'completed' | 'canceled' | 'unknown'
}>

/** Reads the issue from Miotsu; the probe never reports a state it did not observe. */
async function readObservedIssue(
  association: MiotsuObjectiveRunAssociation,
  issueId: number
): Promise<{ ok: true; issue: ObservedIssue } | { ok: false; message: string }> {
  const result = await getMiotsuIssueService().getContext({
    installationId: association.installationId,
    apiOrigin: association.apiOrigin,
    account: association.account,
    issue: String(issueId)
  })
  if (!result.ok) {
    return {
      ok: false,
      message: `issue unavailable: Miotsu did not return issue ${issueId} (${result.error.message}).`
    }
  }
  const issue = result.context.issue
  const stateName =
    result.context.project?.states.find((state) => state.id === issue.stateId)?.name ?? ''
  const lower = stateName.toLowerCase()
  return {
    ok: true,
    issue: {
      identifier: issue.identifier,
      state: issue.archived
        ? 'canceled'
        : /cancel/.test(lower)
          ? 'canceled'
          : /done|complete/.test(lower)
            ? 'completed'
            : 'open'
    }
  }
}

function observationError(_binding: MiotsuObjectiveIssueBinding, message: string) {
  const observationError = redactMiotsuSecretText(message)
  return { issuePresent: true, repositoryState: 'unavailable' as const, observationError }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
