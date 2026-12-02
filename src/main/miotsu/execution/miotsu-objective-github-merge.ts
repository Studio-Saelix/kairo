import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type {
  MiotsuObjectiveMergeRequest,
  MiotsuObjectiveMergeResult
} from './miotsu-objective-execution-ports'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { mergePR, PR_HEAD_MOVED_MERGE_ERROR } from '../../github/client/merge/merge-pr'
import { resolveObjectiveWorkspace } from './miotsu-objective-workspace'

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
  const merged = await mergePR(
    workspace.path,
    number,
    request.method,
    null,
    null,
    request.expectedHeadSha
  )
  if (!merged.ok) {
    return {
      ok: false,
      code: merged.error === PR_HEAD_MOVED_MERGE_ERROR ? 'head_moved' : 'merge_failed',
      message: merged.error
    }
  }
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
  const checks = await readCommitChecks(repoPath, repository, mergeSha)
  const failed = requiredChecks.find((name) => checks.get(name) !== 'passed')
  return failed === undefined
    ? { ok: true, mergeSha, targetBranch: baseBranch }
    : {
        ok: false,
        message: `Required post-merge check did not pass at ${mergeSha}: ${failed}.`
      }
}

async function readCommitChecks(
  repoPath: string,
  repository: string,
  sha: string
): Promise<Map<string, 'passed' | 'failed'>> {
  const { stdout } = await ghExecFileAsync(
    ['api', `repos/${repository}/commits/${sha}/check-runs`, '--paginate'],
    { cwd: repoPath, idempotent: true }
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check-run payload is validated by the reads below.
  const parsed = JSON.parse(stdout) as { check_runs?: unknown }
  const result = new Map<string, 'passed' | 'failed'>()
  if (!Array.isArray(parsed.check_runs)) {
    return result
  }
  for (const run of parsed.check_runs) {
    if (typeof run !== 'object' || run === null) {
      continue
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check-run row is narrowed by the reads below.
    const value = run as { name?: unknown; conclusion?: unknown }
    if (typeof value.name === 'string') {
      result.set(value.name, value.conclusion === 'success' ? 'passed' : 'failed')
    }
  }
  return result
}

function pullRequestNumber(url: string): number | null {
  const match = /\/pull\/(\d+)(?:$|[/?#])/.exec(url)
  return match === null ? null : Number(match[1])
}
