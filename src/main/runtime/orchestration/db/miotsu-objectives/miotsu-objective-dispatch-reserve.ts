import type { OrchestrationDb } from '../orchestration-db'
import type { ObjectiveKey } from './miotsu-objective-issue-binding-store'

/** Claims the one launch slot for a Task before any worker starts; a second advance loses. */
export function reserveMiotsuObjectiveIssueDispatch(
  this: OrchestrationDb,
  key: ObjectiveKey,
  issueId: number,
  intentId: string,
  leaseMs = 2 * 60 * 1000,
  nowMs = Date.now()
): boolean {
  const now = new Date(nowMs)
  const staleBefore = new Date(now.getTime() - leaseMs).toISOString()
  // Compare-and-set: only a null slot, or a pending lease past its cutoff, can change.
  const result = this.db
    .prepare(
      `UPDATE miotsu_objective_issue_bindings
       SET dispatch_id = ?, updated_at = ?
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ? AND issue_id = ?
         AND (
           dispatch_id IS NULL
           OR (dispatch_id LIKE 'pending:%' AND updated_at < ?)
         )`
    )
    .run(
      intentId,
      now.toISOString(),
      key.installationId,
      key.apiOrigin,
      key.account,
      key.objectiveId,
      key.revision,
      issueId,
      staleBefore
    )
  return result.changes > 0
}

/** Renew a lease only while this token still owns it. */
export function renewMiotsuObjectiveIssueDispatch(
  this: OrchestrationDb,
  key: ObjectiveKey,
  issueId: number,
  intentId: string,
  nowMs = Date.now()
): boolean {
  const result = this.db
    .prepare(
      `UPDATE miotsu_objective_issue_bindings
       SET updated_at = ?
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ? AND issue_id = ?
         AND dispatch_id = ?`
    )
    .run(
      new Date(nowMs).toISOString(),
      key.installationId,
      key.apiOrigin,
      key.account,
      key.objectiveId,
      key.revision,
      issueId,
      intentId
    )
  return result.changes > 0
}

/** Record the real Dispatch only while this token still owns the launch slot. */
export function completeMiotsuObjectiveIssueDispatch(
  this: OrchestrationDb,
  key: ObjectiveKey,
  issueId: number,
  intentId: string,
  dispatchId: string,
  error?: string
): boolean {
  const result = this.db
    .prepare(
      `UPDATE miotsu_objective_issue_bindings
       SET dispatch_id = ?, last_error = ?, updated_at = ?
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ? AND issue_id = ?
         AND dispatch_id = ?`
    )
    .run(
      dispatchId,
      error ?? null,
      new Date().toISOString(),
      key.installationId,
      key.apiOrigin,
      key.account,
      key.objectiveId,
      key.revision,
      issueId,
      intentId
    )
  return result.changes > 0
}

/** Clear a failed launch only while this token still owns it. */
export function releaseMiotsuObjectiveIssueDispatch(
  this: OrchestrationDb,
  key: ObjectiveKey,
  issueId: number,
  intentId: string,
  error?: string
): boolean {
  const result = this.db
    .prepare(
      `UPDATE miotsu_objective_issue_bindings
       SET dispatch_id = NULL, last_error = ?, updated_at = ?
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ? AND issue_id = ?
         AND dispatch_id = ?`
    )
    .run(
      error ?? null,
      new Date().toISOString(),
      key.installationId,
      key.apiOrigin,
      key.account,
      key.objectiveId,
      key.revision,
      issueId,
      intentId
    )
  return result.changes > 0
}
