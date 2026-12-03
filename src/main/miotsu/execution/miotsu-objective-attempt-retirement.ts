import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { redactMiotsuSecretText } from '../../../shared/miotsu/miotsu-secret-redaction'
import { resetObjectiveBranchAtPath } from './miotsu-objective-branch-sync'
import type {
  MiotsuObjectiveAttemptRetirementRequest,
  MiotsuObjectiveAttemptRetirementResult
} from './miotsu-objective-execution-ports'
import { resolveObjectiveWorkspace } from './miotsu-objective-workspace'

/**
 * Resets the shared objective branch to the fetched base before closing the failed attempt's pull
 * request. A failed reset therefore leaves the pull request open as evidence, and the caller blocks.
 */
export async function retireObjectiveAttempt(
  runtime: OrcaRuntimeService,
  request: MiotsuObjectiveAttemptRetirementRequest
): Promise<MiotsuObjectiveAttemptRetirementResult> {
  const workspace = await resolveObjectiveWorkspace(runtime, request.branch)
  if (workspace === null) {
    return {
      ok: false,
      message: `no workspace has the claimed branch ${request.branch}; the failed attempt cannot be retired.`
    }
  }
  const reason = redactMiotsuSecretText(request.reason)
  const number = request.pullRequest === null ? null : pullRequestNumber(request.pullRequest)
  const reset = await resetObjectiveBranchAtPath(workspace.path, {
    branch: request.branch,
    baseBranch: request.baseBranch
  })
  if (!reset.ok) {
    return {
      ok: false,
      message:
        number === null
          ? reset.message
          : `pull request #${number} was left open because ${reset.message}`
    }
  }
  if (number !== null) {
    try {
      await ghExecFileAsync(
        ['pr', 'close', String(number), '--repo', request.repository, '--comment', reason],
        { cwd: workspace.path }
      )
    } catch (error) {
      return {
        ok: false,
        message: `pull request #${number} could not be closed after the branch reset: ${describe(error)}`
      }
    }
  }
  return {
    ok: true,
    closedPullRequest: number !== null,
    resetBranch: reset.reset,
    baseSha: reset.baseSha
  }
}

function pullRequestNumber(pullRequest: { number: number; url: string }): number | null {
  if (Number.isSafeInteger(pullRequest.number) && pullRequest.number > 0) {
    return pullRequest.number
  }
  const match = /\/pull\/(\d+)(?:$|[/?#])/.exec(pullRequest.url)
  return match === null ? null : Number(match[1])
}

function describe(error: unknown): string {
  return redactMiotsuSecretText(error instanceof Error ? error.message : String(error))
}
