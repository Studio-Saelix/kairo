import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { MiotsuObjectiveTaskDispatch } from '../../../shared/miotsu/miotsu-objective-types'
import { getMiotsuIssueService } from '../issues/miotsu-issue-service'

export type ObjectiveIssueText = Readonly<{
  identifier: string
  title: string
  description: string
}>

export type ObjectiveIssueTextResult =
  | { ok: true; text: ObjectiveIssueText }
  | { ok: false; message: string }

/** The issue text the dispatch brief must carry; the issue is read with the objective's credential. */
export async function readObjectiveIssueText(
  db: OrchestrationDb,
  task: MiotsuObjectiveTaskDispatch
): Promise<ObjectiveIssueTextResult> {
  const association = db.getMiotsuObjectiveRunByRunId(task.runId)
  if (association === null) {
    return {
      ok: false,
      message: `issue unavailable: Run ${task.runId} has no Miotsu objective association to read issue ${task.issueId}.`
    }
  }
  const result = await getMiotsuIssueService().getContext({
    installationId: association.installationId,
    apiOrigin: association.apiOrigin,
    account: association.account,
    issue: String(task.issueId)
  })
  if (!result.ok) {
    return {
      ok: false,
      message: `issue unavailable: Miotsu did not return issue ${task.issueId} (${result.error.message}).`
    }
  }
  return {
    ok: true,
    text: {
      identifier: result.context.issue.identifier,
      title: result.context.issue.title,
      description: result.context.issue.description
    }
  }
}
