import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type {
  MiotsuObjectiveIssueBinding,
  MiotsuObjectiveObservedEvidence,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation
} from '../../../shared/miotsu/miotsu-objective-types'
import type { MiotsuObjectiveExecutionPorts } from './miotsu-objective-execution-ports'
import { readObjectiveReviewForProbe } from './miotsu-objective-review-provenance'
import { redactMiotsuSecretText } from '../../../shared/miotsu/miotsu-secret-redaction'
import { resolveObjectiveWorkspace } from './miotsu-objective-workspace'
import { getMiotsuIssueService } from '../issues/miotsu-issue-service'
import {
  readCheckedOutHead,
  readObservedRepositoryState,
  readPullRequestChecks,
  readWorkingTreeState,
  runRepositoryChecks
} from './miotsu-objective-github-repository'
import { objectiveDiffViolation } from './miotsu-objective-path-allowlist'
import { verifyObjectiveCriteria } from './miotsu-objective-criteria-verification'
import {
  readPullRequest,
  type PullRequestObservation
} from './miotsu-objective-pull-request-observation'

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
  if ((await readCheckedOutHead(workspace.path)) === null) {
    return observationError(
      binding,
      'repository unavailable: the workspace checkout is unreadable, so no implementation commit can be observed.'
    )
  }
  const workingTree = await readWorkingTreeState(workspace.path)
  if (workingTree.state !== 'clean') {
    return observationError(
      binding,
      `implementation_incomplete: the implementation Task for issue ${binding.issueId} ended with uncommitted changes; a worker that does not commit, push and open a pull request has not finished.`,
      'implementation_incomplete'
    )
  }
  const attemptStartedAt = readAttemptStartedAt(db, binding)
  let pulledRequest: PullRequestObservation
  try {
    // The provider's head is the implementation SHA; the local checkout is not the attempt's identity.
    pulledRequest = await readPullRequest(
      workspace.path,
      binding.repository,
      association.branch,
      binding.baseBranch,
      attemptStartedAt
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
      `implementation_incomplete: no pull request for ${binding.repository} ${association.branch} was created after this attempt started; a worker that ends without its own pull request has not finished.`,
      'implementation_incomplete'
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
    criteria: verifyObjectiveCriteria({
      criteria: objectiveCriteria(objective, binding.issueId),
      tests: tests.tests,
      checks
    }),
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

function readAttemptStartedAt(db: OrchestrationDb, binding: MiotsuObjectiveIssueBinding): string {
  if (binding.dispatchId !== null) {
    const dispatch = db.dispatches.getDispatchContextById(binding.dispatchId)
    if (dispatch?.dispatched_at !== null && dispatch?.dispatched_at !== undefined) {
      return dispatch.dispatched_at
    }
  }
  return binding.createdAt
}

/** The criteria the objective requires for one issue; matching is a separate observation. */
function objectiveCriteria(objective: MiotsuObjectiveRecord, issueId: number): string[] {
  return [
    ...(objective.acceptanceCriteria.find((entry) => entry.issueId === issueId)?.criteria ?? []),
    ...objective.verification.criteria
  ]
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

function observationError(_binding: MiotsuObjectiveIssueBinding, message: string, code?: string) {
  const observationError = redactMiotsuSecretText(message)
  return {
    issuePresent: true,
    repositoryState: 'unavailable' as const,
    observationError,
    ...(code === undefined ? {} : { observationCode: code })
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
