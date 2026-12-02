import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type {
  MiotsuObjectiveMergeRequest,
  MiotsuObjectiveMergeResult
} from './miotsu-objective-execution-ports'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { mergePR, PR_HEAD_MOVED_MERGE_ERROR } from '../../github/client/merge/merge-pr'
import { ownerRepoFromPullRequestUrl } from '../../github/client/github-exec-scope'
import { resolveObjectiveWorkspace } from './miotsu-objective-workspace'
import { readPullRequestChecks } from './miotsu-objective-github-repository'
import { redactMiotsuSecretText } from '../../../shared/miotsu/miotsu-secret-redaction'

/** Merges only the bound repository and base, at the observed head, and verifies the result. */
export async function mergeObjectivePullRequest(
  runtime: OrcaRuntimeService,
  request: MiotsuObjectiveMergeRequest
): Promise<MiotsuObjectiveMergeResult> {
  const workspace = await resolveObjectiveWorkspace(runtime, request.branch)
  if (workspace === null) {
    return {
      ok: false,
      code: 'unsupported_capability',
      message: `no workspace has the claimed branch ${request.branch}; merge cannot run.`
    }
  }
  const number = pullRequestNumber(request.prUrl)
  if (number === null) {
    return { ok: false, code: 'merge_failed', message: 'The pull request URL names no number.' }
  }
  const prRepo = ownerRepoFromPullRequestUrl(request.prUrl)
  if (
    prRepo === null ||
    `${prRepo.owner}/${prRepo.repo}`.toLowerCase() !== request.repository.toLowerCase()
  ) {
    return {
      ok: false,
      code: 'merge_failed',
      message: `The pull request URL does not name the bound repository ${request.repository}.`
    }
  }
  const precondition = await verifyBeforeMerge(workspace.path, request, number)
  if (!precondition.ok) {
    return precondition
  }
  const merged = await mergePR(
    workspace.path,
    number,
    request.method,
    null,
    prRepo,
    request.expectedHeadSha
  )
  if (!merged.ok) {
    return {
      ok: false,
      code: merged.error === PR_HEAD_MOVED_MERGE_ERROR ? 'head_moved' : 'merge_failed',
      message: redactMiotsuSecretText(merged.error)
    }
  }
  try {
    const verification = await verifyMerge(
      workspace.path,
      request.repository,
      number,
      request.baseBranch,
      request.requiredChecks
    )
    if (!verification.ok) {
      return { ok: false, code: 'merge_failed', message: verification.message }
    }
    return {
      ok: true,
      mergeSha: verification.mergeSha,
      targetBranch: verification.targetBranch,
      mergedAt: new Date().toISOString()
    }
  } catch (error) {
    return {
      ok: false,
      code: 'merge_failed',
      message: redactMiotsuSecretText(`post-merge verification failed: ${describe(error)}`)
    }
  }
}

/** Reads the provider's current precondition before any write; a mismatch aborts the merge. */
async function verifyBeforeMerge(
  repoPath: string,
  request: MiotsuObjectiveMergeRequest,
  number: number
): Promise<{ ok: true } | { ok: false; code: 'head_moved' | 'merge_failed'; message: string }> {
  let view: { state?: unknown; headRefOid?: unknown; baseRefName?: unknown }
  try {
    const { stdout } = await ghExecFileAsync(
      [
        'pr',
        'view',
        String(number),
        '--repo',
        request.repository,
        '--json',
        'state,headRefOid,baseRefName'
      ],
      { cwd: repoPath, idempotent: true }
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pull request fields are validated by the reads below.
    view = JSON.parse(stdout) as typeof view
  } catch (error) {
    return {
      ok: false,
      code: 'merge_failed',
      message: redactMiotsuSecretText(`pull request precondition unreadable: ${describe(error)}`)
    }
  }
  if (view.state !== 'OPEN') {
    return {
      ok: false,
      code: 'merge_failed',
      message: `Pull request ${number} is ${String(view.state)}, not open for merging.`
    }
  }
  if (view.headRefOid !== request.expectedHeadSha) {
    return {
      ok: false,
      code: 'head_moved',
      message: `Pull request ${number} head is ${String(view.headRefOid)}, not ${request.expectedHeadSha}.`
    }
  }
  if (view.baseRefName !== request.baseBranch) {
    return {
      ok: false,
      code: 'merge_failed',
      message: `Pull request ${number} targets ${String(view.baseRefName)}, not ${request.baseBranch}.`
    }
  }
  if (request.requiredChecks.length > 0) {
    try {
      const checks = await readPullRequestChecks(
        repoPath,
        request.repository,
        number,
        request.expectedHeadSha
      )
      const failed = request.requiredChecks.find(
        (name) => !checks.some((check) => check.name === name && check.status === 'passed')
      )
      if (failed !== undefined) {
        return {
          ok: false,
          code: 'merge_failed',
          message: `Required check ${failed} did not pass at ${request.expectedHeadSha}.`
        }
      }
    } catch (error) {
      return {
        ok: false,
        code: 'merge_failed',
        message: redactMiotsuSecretText(`required checks unreadable: ${describe(error)}`)
      }
    }
  }
  return { ok: true }
}

async function verifyMerge(
  repoPath: string,
  repository: string,
  number: number,
  baseBranch: string,
  requiredChecks: readonly string[]
): Promise<{ ok: true; mergeSha: string; targetBranch: string } | { ok: false; message: string }> {
  const { stdout } = await ghExecFileAsync(
    [
      'pr',
      'view',
      String(number),
      '--repo',
      repository,
      '--json',
      'state,mergeCommit,baseRefName,url'
    ],
    { cwd: repoPath, idempotent: true }
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pull request fields are validated by the reads below.
  const view = JSON.parse(stdout) as {
    state?: unknown
    mergeCommit?: { oid?: unknown } | null
    baseRefName?: unknown
  }
  if (view.state !== 'MERGED') {
    return { ok: false, message: `Pull request ${number} is ${String(view.state)}, not merged.` }
  }
  const mergeSha = typeof view.mergeCommit?.oid === 'string' ? view.mergeCommit.oid : null
  if (mergeSha === null) {
    return { ok: false, message: `Pull request ${number} reported no merge commit.` }
  }
  if (view.baseRefName !== baseBranch) {
    return {
      ok: false,
      message: `Pull request ${number} merged into ${String(view.baseRefName)}, not ${baseBranch}.`
    }
  }
  if (requiredChecks.length === 0) {
    return { ok: true, mergeSha, targetBranch: baseBranch }
  }
  const checks = await readPullRequestChecks(repoPath, repository, number, mergeSha)
  const failed = requiredChecks.find(
    (name) => !checks.some((check) => check.name === name && check.status === 'passed')
  )
  return failed === undefined
    ? { ok: true, mergeSha, targetBranch: baseBranch }
    : {
        ok: false,
        message: `Required post-merge check did not pass at ${mergeSha}: ${failed}.`
      }
}

function pullRequestNumber(url: string): number | null {
  const match = /\/pull\/(\d+)(?:$|[/?#])/.exec(url)
  return match === null ? null : Number(match[1])
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
