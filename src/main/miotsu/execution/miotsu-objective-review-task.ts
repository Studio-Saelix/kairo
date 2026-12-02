import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { TaskRow } from '../../runtime/orchestration/db/orchestration-records'
import type { MiotsuObjectiveIssueBinding } from '../../../shared/miotsu/miotsu-objective-types'

const REVIEW_TASK_PREFIX = 'KAIRO OBJECTIVE REVIEW TASK'

export type ObjectiveReviewTask = Readonly<{
  issueId: number
  attempt: number
  headSha: string
}>

/**
 * A review Task is a child of the implementation Task and carries an explicit marker, so no other
 * completed Task in the Run can stand in for the independent review. REQ-237.
 */
export function objectiveReviewTaskSpec(input: {
  objectiveId: string
  revision: number
  issueId: number
  issueIdentifier: string
  attempt: number
  headSha: string
  repository: string
  branch: string
  baseBranch: string
}): string {
  return [
    `${REVIEW_TASK_PREFIX} attempt=${input.attempt} head=${input.headSha}`,
    `Review objective ${input.objectiveId} revision ${input.revision}, issue ${input.issueId} (${input.issueIdentifier}) at commit ${input.headSha}.`,
    `Repository ${input.repository}, branch ${input.branch}, base branch ${input.baseBranch}.`,
    'Read the committed diff and its tests; do not change files, commit, push, merge or close the pull request.',
    'Reply with exactly:',
    'Verdict: approve | approved-with-findings-resolved | changes_requested',
    `Commit: ${input.headSha}`,
    'Findings: a fenced ```json block holding an array of {"id","severity","status","text"} objects;',
    'severity is blocking or non_blocking, status is open or resolved, and use [] when none exist.',
    'Prose finding lines are not accepted; an open blocking finding prevents completion unless the principal records an acceptance with a reason.'
  ].join('\n')
}

export function objectiveReviewTaskHead(task: TaskRow): string | null {
  if (!isObjectiveReviewTask(task)) {
    return null
  }
  return /head=([0-9a-f]{40})/i.exec(task.spec)?.[1] ?? null
}

export function isObjectiveReviewTask(task: TaskRow): boolean {
  return task.spec.startsWith(REVIEW_TASK_PREFIX)
}

/** The review Task for this implementation Task and attempt; a retry never reuses an earlier review. */
export function findObjectiveReviewTask(
  db: OrchestrationDb,
  input: { runId: string; implementationTaskId: string; attempt: number }
): TaskRow | null {
  for (const task of db.listTasks({ runId: input.runId })) {
    if (task.parent_id !== input.implementationTaskId || !isObjectiveReviewTask(task)) {
      continue
    }
    if (reviewTaskAttempt(task) === input.attempt) {
      return task
    }
  }
  return null
}

function reviewTaskAttempt(task: TaskRow): number | null {
  const match = /attempt=(\d+)/.exec(task.spec)
  return match === null ? null : Number(match[1])
}

export function createObjectiveReviewTask(
  db: OrchestrationDb,
  input: {
    runId: string
    implementationTaskId: string
    objectiveId: string
    revision: number
    binding: MiotsuObjectiveIssueBinding
    issueIdentifier: string
    headSha: string
    branch: string
  }
): TaskRow {
  return db.createTask({
    runId: input.runId,
    parentId: input.implementationTaskId,
    taskTitle: `Review issue ${input.binding.issueId}`,
    displayName: `Review issue ${input.binding.issueId}`,
    spec: objectiveReviewTaskSpec({
      objectiveId: input.objectiveId,
      revision: input.revision,
      issueId: input.binding.issueId,
      issueIdentifier: input.issueIdentifier,
      attempt: input.binding.attempts,
      headSha: input.headSha,
      repository: input.binding.repository,
      branch: input.branch,
      baseBranch: input.binding.baseBranch
    })
  })
}
