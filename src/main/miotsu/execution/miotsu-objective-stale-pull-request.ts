import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type {
  MiotsuObjectiveIssueBinding,
  MiotsuObjectiveRunAssociation
} from '../../../shared/miotsu/miotsu-objective-types'
import { objectiveBindingKey } from './miotsu-objective-execution-binding'
import {
  attemptRetirementFailureMessage,
  objectiveBranchOccupiedBySibling
} from './miotsu-objective-attempt-retirement-recovery'
import type { MiotsuObjectiveExecutionPorts } from './miotsu-objective-execution-ports'

/**
 * A pull request opened before this attempt is stale evidence. Retire it with its branch state so
 * the issue starts from the base and can open its own pull request instead of reusing the old one.
 */
export async function repairStalePullRequest(
  db: OrchestrationDb,
  ports: MiotsuObjectiveExecutionPorts,
  association: MiotsuObjectiveRunAssociation,
  binding: MiotsuObjectiveIssueBinding
): Promise<{ ok: true } | { ok: false; message: string; retirementFailure?: string }> {
  if (binding.issueKind !== 'code' || ports.findOpenPullRequest === undefined) {
    return { ok: true }
  }
  const found = await ports.findOpenPullRequest({
    repository: binding.repository,
    branch: association.branch,
    baseBranch: binding.baseBranch
  })
  if (!found.ok) {
    return {
      ok: false,
      message: `fresh_attempt_unverified: the open pull requests for ${binding.repository} ${association.branch} could not be read: ${found.message}`
    }
  }
  if (found.pullRequest === null) {
    return { ok: true }
  }
  // A sibling's pull request is not stale evidence; never close or reset under an undecided Task.
  if (
    objectiveBranchOccupiedBySibling(
      db,
      association,
      objectiveBindingKey(association),
      new Set([binding.issueId])
    )
  ) {
    return {
      ok: false,
      message: `stale_pull_request: another Task is running on ${association.branch}; issue ${binding.issueId} waits so it never closes or resets a live attempt.`
    }
  }
  const number =
    found.pullRequest.number > 0 ? `#${found.pullRequest.number}` : found.pullRequest.url
  if (ports.retireAttempt === undefined) {
    return {
      ok: false,
      message: `stale_pull_request: ${binding.repository} already has open pull request ${number} for ${association.branch} from an earlier attempt, and no retirement adapter can close it before issue ${binding.issueId} starts.`
    }
  }
  const reason = `stale_pull_request: issue ${binding.issueId} started on a branch whose open pull request ${number} belonged to an earlier attempt.`
  const retired = await ports.retireAttempt({
    repository: binding.repository,
    branch: association.branch,
    baseBranch: binding.baseBranch,
    issueId: binding.issueId,
    reason,
    pullRequest: found.pullRequest
  })
  if (!retired.ok) {
    // The stale attempt was not removed: keep its marker so a resume retries it before any dispatch.
    db.setMiotsuObjectiveIssueRetirement(objectiveBindingKey(association), binding.issueId, {
      state: 'failed',
      pullRequest: found.pullRequest,
      reason,
      error: retired.message,
      attempts: 1
    })
    return {
      ok: false,
      message: `stale_pull_request: open pull request ${number} for ${association.branch} could not be retired before issue ${binding.issueId} starts: ${retired.message}`,
      retirementFailure: attemptRetirementFailureMessage(
        binding.issueId,
        association.branch,
        retired.message
      )
    }
  }
  return { ok: true }
}
