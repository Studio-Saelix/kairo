import type { OrchestrationDb } from '../orchestration-db'
import type { ObjectiveKey } from './miotsu-objective-issue-binding-store'

/** Claims the one launch slot for a Task before any worker starts; a second advance loses. */
export function reserveMiotsuObjectiveIssueDispatch(
  this: OrchestrationDb,
  key: ObjectiveKey,
  issueId: number,
  intentId: string
): boolean {
  const result = this.db
    .prepare(
      `UPDATE miotsu_objective_issue_bindings
       SET dispatch_id = ?, updated_at = ?
       WHERE installation_id = ? AND api_origin = ? AND account = ?
         AND objective_id = ? AND revision = ? AND issue_id = ?
         AND (dispatch_id IS NULL OR dispatch_id LIKE 'pending:%')`
    )
    .run(
      intentId,
      new Date().toISOString(),
      key.installationId,
      key.apiOrigin,
      key.account,
      key.objectiveId,
      key.revision,
      issueId
    )
  return result.changes > 0
}
