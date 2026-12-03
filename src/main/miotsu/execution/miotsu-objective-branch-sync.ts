import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { redactMiotsuSecretText } from '../../../shared/miotsu/miotsu-secret-redaction'
import type {
  MiotsuObjectiveBranchSyncRequest,
  MiotsuObjectiveBranchSyncResult
} from './miotsu-objective-execution-ports'
import type { MiotsuObjectiveObservedTest } from '../../../shared/miotsu/miotsu-objective-types'
import { runRepositoryChecks } from './miotsu-objective-github-repository'
import { isSha } from './miotsu-objective-receipt-values'
import { resolveObjectiveWorkspace } from './miotsu-objective-workspace'

/**
 * Fetches the pinned base, proves it contains every prerequisite merge, then resets or rebases the
 * objective branch onto it. An already-squashed worker commit is dropped by rebase patch identity;
 * a genuine conflict aborts the rebase and names its files. Tests run only for recovery.
 */
export async function syncObjectiveBranch(
  runtime: OrcaRuntimeService,
  request: MiotsuObjectiveBranchSyncRequest
): Promise<MiotsuObjectiveBranchSyncResult> {
  const workspace = await resolveObjectiveWorkspace(runtime, request.branch)
  if (workspace === null) {
    return {
      ok: false,
      code: 'sync_failed',
      message: `no workspace has the claimed branch ${request.branch}; the objective branch cannot be refreshed.`
    }
  }
  return syncObjectiveBranchAtPath(workspace.path, request)
}

/** The git half of the refresh, so the ordering can be proved against real commits. */
export async function syncObjectiveBranchAtPath(
  repoPath: string,
  request: MiotsuObjectiveBranchSyncRequest
): Promise<MiotsuObjectiveBranchSyncResult> {
  if (!request.requiredMergeShas.every((sha) => isSha(sha))) {
    return {
      ok: false,
      code: 'base_missing_merge',
      message: 'A prerequisite merge commit id is not a commit, so the base cannot be proven.'
    }
  }
  try {
    const branch = await git(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD'])
    if (branch.stdout.trim() !== request.branch) {
      return {
        ok: false,
        code: 'sync_failed',
        message: `The workspace is on ${branch.stdout.trim()}, not the claimed branch ${request.branch}.`
      }
    }
    const status = await git(repoPath, ['status', '--porcelain'])
    if (status.stdout.trim().length > 0) {
      return {
        ok: false,
        code: 'sync_failed',
        message: 'The workspace has uncommitted changes; its branch is never moved under a worker.'
      }
    }
    // Fetch the branch refs too, so force-with-lease sees the remote head it is replacing.
    await git(repoPath, ['fetch', '--prune', 'origin'])
    const base = (
      await git(repoPath, ['rev-parse', '--verify', `origin/${request.baseBranch}^{commit}`])
    ).stdout.trim()
    if (!isSha(base)) {
      return {
        ok: false,
        code: 'base_missing_merge',
        message: `The fetched base ${request.baseBranch} is not a commit.`
      }
    }
    for (const mergeSha of request.requiredMergeShas) {
      if (!(await isAncestor(repoPath, mergeSha, base))) {
        return {
          ok: false,
          code: 'base_missing_merge',
          message: `The fetched base ${request.baseBranch} at ${base} does not contain prerequisite merge ${mergeSha}.`
        }
      }
    }
    const headBefore = (await git(repoPath, ['rev-parse', 'HEAD'])).stdout.trim()
    if (headBefore !== base) {
      if (await isAncestor(repoPath, headBefore, base)) {
        await git(repoPath, ['reset', '--hard', base])
      } else {
        try {
          await git(repoPath, ['rebase', base])
        } catch (error) {
          const conflictingFiles = await conflictedFiles(repoPath)
          await git(repoPath, ['rebase', '--abort']).catch(() => undefined)
          return {
            ok: false,
            code: 'sync_conflict',
            message: redactMiotsuSecretText(
              `Rebasing ${request.branch} onto ${base} hit conflicts: ${describe(error)}`
            ),
            conflictingFiles
          }
        }
      }
    }
    const headSha = (await git(repoPath, ['rev-parse', 'HEAD'])).stdout.trim()
    if (!(await isAncestor(repoPath, base, headSha))) {
      return {
        ok: false,
        code: 'sync_failed',
        message: `The refreshed branch at ${headSha} is not based on ${base}.`
      }
    }
    let tests: readonly MiotsuObjectiveObservedTest[] | undefined
    if (request.runTests) {
      const observed = await runRepositoryChecks(repoPath, headSha)
      if (!observed.ok) {
        return { ok: false, code: 'sync_failed', message: observed.message }
      }
      tests = observed.tests
      const failed = observed.tests.find((test) => test.status === 'failed')
      if (failed !== undefined) {
        return {
          ok: false,
          code: 'tests_failed',
          message: `The repository's ${failed.command} test failed on the recovered head ${headSha}.`
        }
      }
    }
    const remoteHead = await remoteHeadOf(repoPath, request.branch)
    if (remoteHead !== headSha) {
      await git(repoPath, [
        'push',
        '--force-with-lease',
        'origin',
        `HEAD:refs/heads/${request.branch}`
      ])
    }
    return {
      ok: true,
      baseSha: base,
      headSha,
      ...(tests === undefined ? {} : { tests })
    }
  } catch (error) {
    return {
      ok: false,
      code: 'sync_failed',
      message: redactMiotsuSecretText(
        `The objective branch ${request.branch} could not be refreshed: ${describe(error)}`
      )
    }
  }
}

/**
 * Resets the shared objective branch to the fetched base. A failed attempt's commits are dropped
 * instead of rebased, so an independent issue never starts on the failed change.
 */
export async function resetObjectiveBranchAtPath(
  repoPath: string,
  request: Readonly<{ branch: string; baseBranch: string }>
): Promise<{ ok: true; baseSha: string; reset: boolean } | { ok: false; message: string }> {
  try {
    const branch = await git(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD'])
    if (branch.stdout.trim() !== request.branch) {
      return {
        ok: false,
        message: `The workspace is on ${branch.stdout.trim()}, not the claimed branch ${request.branch}.`
      }
    }
    await git(repoPath, ['fetch', '--prune', 'origin'])
    const base = (
      await git(repoPath, ['rev-parse', '--verify', `origin/${request.baseBranch}^{commit}`])
    ).stdout.trim()
    if (!isSha(base)) {
      return {
        ok: false,
        message: `The fetched base ${request.baseBranch} is not a commit.`
      }
    }
    const headBefore = (await git(repoPath, ['rev-parse', 'HEAD'])).stdout.trim()
    const reset = headBefore !== base
    if (reset) {
      await git(repoPath, ['reset', '--hard', base])
    }
    const remoteHead = await remoteHeadOf(repoPath, request.branch)
    if (remoteHead !== base) {
      await git(repoPath, [
        'push',
        '--force-with-lease',
        'origin',
        `HEAD:refs/heads/${request.branch}`
      ])
    }
    return { ok: true, baseSha: base, reset }
  } catch (error) {
    return {
      ok: false,
      message: redactMiotsuSecretText(
        `The objective branch ${request.branch} could not be reset to ${request.baseBranch}: ${describe(error)}`
      )
    }
  }
}

function git(
  repoPath: string,
  args: readonly string[]
): Promise<{ stdout: string; stderr: string }> {
  return gitExecFileAsync([...args], { cwd: repoPath })
}

async function isAncestor(
  repoPath: string,
  ancestor: string,
  descendant: string
): Promise<boolean> {
  try {
    await git(repoPath, ['merge-base', '--is-ancestor', ancestor, descendant])
    return true
  } catch {
    return false
  }
}

async function conflictedFiles(repoPath: string): Promise<string[]> {
  try {
    const { stdout } = await git(repoPath, ['diff', '--name-only', '--diff-filter=U'])
    return stdout
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
  } catch {
    return []
  }
}

async function remoteHeadOf(repoPath: string, branch: string): Promise<string | null> {
  try {
    const { stdout } = await git(repoPath, ['rev-parse', '--verify', `origin/${branch}^{commit}`])
    return stdout.trim()
  } catch {
    return null
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
