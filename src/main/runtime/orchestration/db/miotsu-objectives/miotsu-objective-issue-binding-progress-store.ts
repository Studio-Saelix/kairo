import type { OrchestrationDb } from '../orchestration-db'
import type {
  MiotsuObjectiveAttemptRetirement,
  MiotsuObjectiveIssueBinding,
  MiotsuObjectiveIssueTransition
} from '../../../../../shared/miotsu/miotsu-objective-execution-types'
import type { ObjectiveKey } from './miotsu-objective-issue-binding-store'

/** Records the pinned base commit the worker's attempt starts from. */
export function setMiotsuObjectiveIssueBaseSha(
  this: OrchestrationDb,
  key: ObjectiveKey,
  issueId: number,
  baseSha: string | null
): MiotsuObjectiveIssueBinding | null {
  this.db
    .prepare(
      `UPDATE miotsu_objective_issue_bindings
       SET base_sha = ?, updated_at = ?
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ? AND issue_id = ?`
    )
    .run(
      baseSha,
      new Date().toISOString(),
      key.installationId,
      key.apiOrigin,
      key.account,
      key.objectiveId,
      key.revision,
      issueId
    )
  return this.getMiotsuObjectiveIssueBinding(key, issueId)
}

/** Records that the one automatic merge-conflict recovery ran for this attempt. */ export function setMiotsuObjectiveIssueConflictRecovery(
  this: OrchestrationDb,
  key: ObjectiveKey,
  issueId: number,
  recoveredAt: string | null
): MiotsuObjectiveIssueBinding | null {
  this.db
    .prepare(
      `UPDATE miotsu_objective_issue_bindings
       SET conflict_recovery_at = ?, updated_at = ?
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ? AND issue_id = ?`
    )
    .run(
      recoveredAt,
      new Date().toISOString(),
      key.installationId,
      key.apiOrigin,
      key.account,
      key.objectiveId,
      key.revision,
      issueId
    )
  return this.getMiotsuObjectiveIssueBinding(key, issueId)
}

/** Records the Planning transition once, before the issue is marked complete and dependents unlock. */
export function setMiotsuObjectiveIssueTransition(
  this: OrchestrationDb,
  key: ObjectiveKey,
  issueId: number,
  transition: MiotsuObjectiveIssueTransition
): MiotsuObjectiveIssueBinding | null {
  this.db
    .prepare(
      `UPDATE miotsu_objective_issue_bindings
       SET transition = ?, updated_at = ?
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ? AND issue_id = ?`
    )
    .run(
      JSON.stringify(transition),
      new Date().toISOString(),
      key.installationId,
      key.apiOrigin,
      key.account,
      key.objectiveId,
      key.revision,
      issueId
    )
  return this.getMiotsuObjectiveIssueBinding(key, issueId)
}

/** Keeps a deferred or failed attempt retirement until the branch is free and it succeeds. */
export function setMiotsuObjectiveIssueRetirement(
  this: OrchestrationDb,
  key: ObjectiveKey,
  issueId: number,
  retirement: MiotsuObjectiveAttemptRetirement | null
): MiotsuObjectiveIssueBinding | null {
  this.db
    .prepare(
      `UPDATE miotsu_objective_issue_bindings
       SET retirement = ?, updated_at = ?
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ? AND issue_id = ?`
    )
    .run(
      retirement === null ? null : JSON.stringify(retirement),
      new Date().toISOString(),
      key.installationId,
      key.apiOrigin,
      key.account,
      key.objectiveId,
      key.revision,
      issueId
    )
  return this.getMiotsuObjectiveIssueBinding(key, issueId)
}

export function readMiotsuObjectiveIssueRetirement(
  value: string | null
): MiotsuObjectiveAttemptRetirement | null {
  if (value === null) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(value)
    return isMiotsuObjectiveAttemptRetirement(parsed) ? parsed : null
  } catch {
    return null
  }
}

function isMiotsuObjectiveAttemptRetirement(
  entry: unknown
): entry is MiotsuObjectiveAttemptRetirement {
  if (
    typeof entry !== 'object' ||
    entry === null ||
    !('state' in entry) ||
    !('reason' in entry) ||
    !('error' in entry) ||
    !('attempts' in entry) ||
    !('pullRequest' in entry)
  ) {
    return false
  }
  if (
    (entry.state !== 'pending' && entry.state !== 'failed') ||
    typeof entry.reason !== 'string' ||
    (entry.error !== null && typeof entry.error !== 'string') ||
    typeof entry.attempts !== 'number'
  ) {
    return false
  }
  if (entry.pullRequest === null) {
    return true
  }
  return (
    typeof entry.pullRequest === 'object' &&
    entry.pullRequest !== null &&
    'number' in entry.pullRequest &&
    typeof entry.pullRequest.number === 'number' &&
    'url' in entry.pullRequest &&
    typeof entry.pullRequest.url === 'string'
  )
}

export function readStringArray(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) && parsed.every((entry) => typeof entry === 'string') ? parsed : []
  } catch {
    return []
  }
}

export function readNumberArray(value: string): number[] {
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) && parsed.every((entry) => typeof entry === 'number') ? parsed : []
  } catch {
    return []
  }
}
