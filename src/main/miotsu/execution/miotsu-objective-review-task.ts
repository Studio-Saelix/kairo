import { randomBytes } from 'node:crypto'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { TaskRow } from '../../runtime/orchestration/db/orchestration-records'
import type { MiotsuObjectiveIssueBinding } from '../../../shared/miotsu/miotsu-objective-types'

const REVIEW_TASK_PREFIX = 'KAIRO OBJECTIVE REVIEW TASK'
const NONCE_PATTERN = /(?:^|\s)nonce=([A-Za-z0-9_-]{4,64})(?=\s|$)/

/** A review that produces no usable report is retried this many times before the issue pauses. */
export const MAX_OBJECTIVE_REVIEW_ATTEMPTS = 3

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
  reviewAttempt?: number
  headSha: string
  repository: string
  branch: string
  baseBranch: string
  nonce?: string
}): string {
  const nonce = input.nonce ?? issueReviewNonce()
  return [
    `${REVIEW_TASK_PREFIX} attempt=${input.attempt} review=${input.reviewAttempt ?? 1} head=${input.headSha} nonce=${nonce}`,
    `Review objective ${input.objectiveId} revision ${input.revision}, issue ${input.issueId} (${input.issueIdentifier}) at commit ${input.headSha}.`,
    `Repository ${input.repository}, branch ${input.branch}, base branch ${input.baseBranch}.`,
    'Read the committed diff and its tests; do not change files, commit, push, merge or close the pull request.',
    'This review report is machine-read. The exact output block below is required and is the whole answer.',
    'Any general worker summary instruction does not apply to a review task; do not reply with prose only.',
    "The verdict must repeat this Task's nonce from the header on its own Nonce: line; the header itself is not part of the answer.",
    "For an approval with no findings, reply with this block, replacing <nonce> with the Task's nonce:",
    'Verdict: approve',
    `Commit: ${input.headSha}`,
    'Nonce: <nonce>',
    'Findings:',
    '```json',
    '[]',
    '```',
    'Use approved-with-findings-resolved or changes_requested instead of approve when they apply.',
    'With findings, the fenced json block holds an array of {"id","severity","status","text"} objects;',
    'severity is blocking or non_blocking, status is open or resolved, and use [] when none exist.',
    'Prose finding lines are not accepted; an open blocking finding prevents completion unless the principal records an acceptance with a reason.'
  ].join('\n')
}

function issueReviewNonce(): string {
  return randomBytes(6).toString('hex')
}

/** The nonce issued for this review Task; a verdict must repeat it to be attributable. */
export function objectiveReviewTaskNonce(task: TaskRow): string | null {
  if (!isObjectiveReviewTask(task)) {
    return null
  }
  return NONCE_PATTERN.exec(task.spec)?.[1] ?? null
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

/** The Nth review Task for this implementation attempt; an older review never stands in for a retry. */
export function findObjectiveReviewTask(
  db: OrchestrationDb,
  input: {
    runId: string
    implementationTaskId: string
    attempt: number
    /** When omitted the latest review attempt for the implementation attempt is returned. */
    reviewAttempt?: number
  }
): TaskRow | null {
  let found: TaskRow | null = null
  let foundReviewAttempt = 0
  for (const task of db.tasks.listTasks({ runId: input.runId })) {
    if (task.parent_id !== input.implementationTaskId || !isObjectiveReviewTask(task)) {
      continue
    }
    if (reviewTaskAttempt(task) !== input.attempt) {
      continue
    }
    const reviewAttempt = reviewTaskReviewAttempt(task)
    if (input.reviewAttempt !== undefined && reviewAttempt !== input.reviewAttempt) {
      continue
    }
    if (found === null || reviewAttempt > foundReviewAttempt) {
      found = task
      foundReviewAttempt = reviewAttempt
    }
  }
  return found
}

function reviewTaskAttempt(task: TaskRow): number | null {
  const match = /(?:^|\s)attempt=(\d+)/.exec(task.spec)
  return match === null ? null : Number(match[1])
}

export function reviewTaskReviewAttempt(task: TaskRow): number {
  const match = /(?:^|\s)review=(\d+)/.exec(task.spec)
  return match === null ? 1 : Number(match[1])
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
    reviewAttempt: number
    headSha: string
    branch: string
  }
): TaskRow {
  return db.tasks.createTask({
    runId: input.runId,
    parentId: input.implementationTaskId,
    taskTitle: `Review issue ${input.binding.issueId}`,
    displayName: `Review issue ${input.binding.issueId} attempt ${input.reviewAttempt}`,
    spec: objectiveReviewTaskSpec({
      objectiveId: input.objectiveId,
      revision: input.revision,
      issueId: input.binding.issueId,
      issueIdentifier: input.issueIdentifier,
      attempt: input.binding.attempts,
      reviewAttempt: input.reviewAttempt,
      headSha: input.headSha,
      repository: input.binding.repository,
      branch: input.branch,
      baseBranch: input.binding.baseBranch
    })
  })
}
