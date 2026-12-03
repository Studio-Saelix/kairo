import type { OrchestrationDb } from '../orchestration-db'
import type { MiotsuObjectiveIssueBinding } from '../../../../../shared/miotsu/miotsu-objective-execution-types'
import type { ObjectiveKey } from './miotsu-objective-issue-binding-store'

/** Starts a new implementation attempt; its reviews begin at attempt one again. */
export function incrementMiotsuObjectiveIssueAttempt(
  this: OrchestrationDb,
  key: ObjectiveKey,
  issueId: number
): MiotsuObjectiveIssueBinding | null {
  this.db
    .prepare(
      `UPDATE miotsu_objective_issue_bindings
       SET attempts = attempts + 1, review_attempts = 0, review_failures = 0,
           gate_state = 'pending', dispatch_id = NULL, base_sha = NULL,
           conflict_recovery_at = NULL, last_error = NULL, updated_at = ?
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ? AND issue_id = ?`
    )
    .run(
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

/** Advances the review ordinal past every existing review Task, so a retry never collides. */
export function incrementMiotsuObjectiveIssueReviewAttempt(
  this: OrchestrationDb,
  key: ObjectiveKey,
  issueId: number,
  after = 0
): MiotsuObjectiveIssueBinding | null {
  this.db
    .prepare(
      `UPDATE miotsu_objective_issue_bindings
       SET review_attempts = MAX(review_attempts, ?) + 1, updated_at = ?
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ? AND issue_id = ?`
    )
    .run(
      after,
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

/** Records an unusable report and counts it against the bounded review cycle. */
export function recordMiotsuObjectiveIssueReviewFailure(
  this: OrchestrationDb,
  key: ObjectiveKey,
  issueId: number,
  error: string
): MiotsuObjectiveIssueBinding | null {
  this.db
    .prepare(
      `UPDATE miotsu_objective_issue_bindings
       SET review_failures = review_failures + 1, last_error = ?, updated_at = ?
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ? AND issue_id = ?`
    )
    .run(
      error,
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

/** Clears exhaustion so the product's retry action can request a fresh bounded review cycle. */
export function resetMiotsuObjectiveIssueReviewCycle(
  this: OrchestrationDb,
  key: ObjectiveKey,
  issueId: number
): MiotsuObjectiveIssueBinding | null {
  this.db
    .prepare(
      `UPDATE miotsu_objective_issue_bindings
       SET review_failures = 0, paused = 0, last_error = NULL, updated_at = ?
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ? AND issue_id = ?`
    )
    .run(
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

export type MiotsuObjectiveReviewAttemptStoreMethods = {
  incrementMiotsuObjectiveIssueAttempt: typeof incrementMiotsuObjectiveIssueAttempt
  incrementMiotsuObjectiveIssueReviewAttempt: typeof incrementMiotsuObjectiveIssueReviewAttempt
  recordMiotsuObjectiveIssueReviewFailure: typeof recordMiotsuObjectiveIssueReviewFailure
  resetMiotsuObjectiveIssueReviewCycle: typeof resetMiotsuObjectiveIssueReviewCycle
}

export function attachMiotsuObjectiveReviewAttemptStore(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    incrementMiotsuObjectiveIssueAttempt,
    incrementMiotsuObjectiveIssueReviewAttempt,
    recordMiotsuObjectiveIssueReviewFailure,
    resetMiotsuObjectiveIssueReviewCycle
  })
}
