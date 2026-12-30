import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation
} from '../../../shared/miotsu/miotsu-objective-types'
import { createObjectiveTestContext } from './miotsu-objective-test-fixture'
import { MiotsuObjectiveExecutor } from './miotsu-objective-executor'
import {
  BRANCH,
  OBJECTIVE_ID,
  SHA,
  bindingKey,
  bindings,
  objective,
  ports
} from './miotsu-objective-executor-test-data'
import { createRootDispatch } from '../../runtime/orchestration/db/root-dispatch-test-fixture'
import { readIndependentObjectiveReview } from './miotsu-objective-review-provenance'
import {
  MAX_OBJECTIVE_REVIEW_ATTEMPTS,
  objectiveReviewTaskNonce,
  objectiveReviewTaskSpec
} from './miotsu-objective-review-task'

let cleanup: (() => Promise<void>) | null = null

afterEach(async () => {
  await cleanup?.()
  cleanup = null
})

async function startedObjective(): Promise<{
  context: Awaited<ReturnType<typeof createObjectiveTestContext>>
  association: MiotsuObjectiveRunAssociation
  objective: MiotsuObjectiveRecord
}> {
  const context = await createObjectiveTestContext({ objective: objective() })
  cleanup = context.cleanup
  const claimed = await context.service.claim({ objective: OBJECTIVE_ID, branch: BRANCH })
  if (!claimed.ok) {
    throw new Error(`claim failed: ${claimed.error.code}`)
  }
  const started = await context.service.start({
    objective: OBJECTIVE_ID,
    runId: claimed.association.runId
  })
  if (!started.ok) {
    throw new Error(`start failed: ${started.error.code}`)
  }
  return { context, association: started.association, objective: context.server.objective }
}

function completeTask(
  context: Awaited<ReturnType<typeof createObjectiveTestContext>>,
  taskId: string,
  result: unknown
): void {
  context.db.dispatchCompletion.completeActiveDispatchesForTask(taskId)
  context.db.taskStatus.updateTaskStatus(taskId, 'completed', JSON.stringify(result))
}

function completeReviewWithProse(
  context: Awaited<ReturnType<typeof createObjectiveTestContext>>,
  reviewId: string,
  body: string,
  messageId: string
): void {
  completeTask(context, reviewId, {
    provenance: 'worker_report',
    outcome: 'completed',
    messageId,
    subject: 'Review done',
    body
  })
}

function reviewTasksFor(
  context: Awaited<ReturnType<typeof createObjectiveTestContext>>,
  association: MiotsuObjectiveRunAssociation,
  implementationTaskId: string
) {
  return context.db.tasks
    .listTasks({ runId: association.runId })
    .filter((task) => task.parent_id === implementationTaskId)
}

function latestReviewTask(
  context: Awaited<ReturnType<typeof createObjectiveTestContext>>,
  association: MiotsuObjectiveRunAssociation,
  implementationTaskId: string
) {
  return reviewTasksFor(context, association, implementationTaskId).at(-1)!
}

function reviewTask(
  context: Awaited<ReturnType<typeof createObjectiveTestContext>>,
  runId: string,
  implementationTaskId: string,
  attempt: number,
  reviewAttempt = 1
) {
  const task = context.db.tasks.createTask({
    runId,
    parentId: implementationTaskId,
    spec: objectiveReviewTaskSpec({
      objectiveId: 'obj-review-test',
      revision: 1,
      issueId: 101,
      issueIdentifier: 'MKT-101',
      attempt,
      reviewAttempt,
      headSha: SHA,
      repository: 'acme/miotsu',
      branch: BRANCH,
      baseBranch: 'main'
    })
  })
  context.db.workerStarts.createStartingWorkerDispatch({
    taskId: task.id,
    taskRunId: runId,
    creator: { kind: 'system' },
    maxDepth: 10,
    startOptions: { agent: 'claude' }
  })
  return task
}

function implementationAgent(
  context: Awaited<ReturnType<typeof createObjectiveTestContext>>,
  taskId: string,
  runId: string
): void {
  context.db.workerStarts.createStartingWorkerDispatch({
    taskId,
    taskRunId: runId,
    creator: { kind: 'system' },
    maxDepth: 10,
    startOptions: { agent: 'codex' }
  })
}

function exactBlock(nonce: string): string {
  return [
    'The review is complete.',
    '',
    'Verdict: approve',
    `Commit: ${SHA}`,
    `Nonce: ${nonce}`,
    'Findings:',
    '```json',
    '[]',
    '```'
  ].join('\n')
}

describe('objective review evidence retries', () => {
  it('states that the exact block overrides a general worker summary', () => {
    const spec = objectiveReviewTaskSpec({
      objectiveId: 'obj-review-test',
      revision: 1,
      issueId: 101,
      issueIdentifier: 'MKT-101',
      attempt: 0,
      headSha: SHA,
      repository: 'acme/miotsu',
      branch: BRANCH,
      baseBranch: 'main'
    })
    expect(spec).toContain('The exact output block below is required')
    expect(spec).toContain('general worker summary instruction does not apply')
    expect(spec).toContain(`Commit: ${SHA}`)
    expect(spec).toContain('Nonce: <nonce>')
    expect(spec).toMatch(/nonce=[A-Za-z0-9_-]{4,64}/)
    expect(spec).toContain('```json\n[]\n```')
  })

  it('refuses a prose-only review, retries to the bound and pauses with the reason', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
    completeTask(context, binding.taskId, { outcome: 'completed' })
    const dispatch = vi.fn(async (task: { taskId: string }) => {
      const created = createRootDispatch(context.db, task.taskId, 'reviewer-agent')
      return { ok: true as const, dispatchId: created.id }
    })
    const executor = new MiotsuObjectiveExecutor(context.db, ports({ dispatch }))

    let advanced = await executor.advance(association, objectiveRecord)
    expect(advanceReviewAttempts(context, association, binding.taskId)).toBe(1)
    expect(advanced.failedIssues).toEqual([])

    for (let attempt = 1; attempt <= MAX_OBJECTIVE_REVIEW_ATTEMPTS; attempt += 1) {
      const review = latestReviewTask(context, association, binding.taskId)
      completeReviewWithProse(
        context,
        review.id,
        'The review is complete and looks good.',
        `msg_prose_${attempt}`
      )
      advanced = await executor.advance(association, objectiveRecord)
    }

    const after = context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 101)!
    expect(advanced.pausedIssues).toEqual([101])
    expect(advanced.failedIssues).toEqual([])
    expect(after.paused).toBe(true)
    expect(after.lastError).toContain('review_attempts_exhausted')
    expect(after.lastError).toContain('Retry issue 101')
    expect(reviewTasksFor(context, association, binding.taskId)).toHaveLength(
      MAX_OBJECTIVE_REVIEW_ATTEMPTS
    )
    expect(dispatch).toHaveBeenCalledTimes(MAX_OBJECTIVE_REVIEW_ATTEMPTS)
  })

  it('accepts the exact block embedded in prose when it pins the commit', async () => {
    const { context, association } = await startedObjective()
    const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
    implementationAgent(context, binding.taskId, association.runId)
    const review = reviewTask(context, association.runId, binding.taskId, binding.attempts)
    completeReviewWithProse(
      context,
      review.id,
      exactBlock(objectiveReviewTaskNonce(review)!),
      'msg_embedded'
    )

    const read = readIndependentObjectiveReview(context.db, {
      runId: association.runId,
      implementationTaskId: binding.taskId,
      implementationHeadSha: SHA,
      attempt: binding.attempts
    })
    expect(read.ok).toBe(true)
    if (read.ok) {
      expect(read.review.verdict).toBe('approve')
      expect(read.review.findingsRecorded).toBe(true)
      expect(read.review.findings).toEqual([])
    }
  })

  it('refuses the prompt example cropped without the issued nonce', async () => {
    const { context, association } = await startedObjective()
    const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
    implementationAgent(context, binding.taskId, association.runId)
    const review = reviewTask(context, association.runId, binding.taskId, binding.attempts)
    const lines = review.spec.split('\n')
    const start = lines.findIndex((line) => line.startsWith('For an approval with no findings'))
    const end = lines.indexOf(
      'Use approved-with-findings-resolved or changes_requested instead of approve when they apply.'
    )
    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)
    const excerpt = lines.slice(start, end).join('\n')
    expect(excerpt).not.toContain(objectiveReviewTaskNonce(review)!)
    completeReviewWithProse(context, review.id, excerpt, 'msg_cropped_example')

    const read = readIndependentObjectiveReview(context.db, {
      runId: association.runId,
      implementationTaskId: binding.taskId,
      implementationHeadSha: SHA,
      attempt: binding.attempts
    })
    expect(read.ok).toBe(false)
    if (!read.ok) {
      expect(read.message).toContain('Nonce')
    }
  })

  it('refuses a report with a verdict but no commit', async () => {
    const { context, association } = await startedObjective()
    const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
    implementationAgent(context, binding.taskId, association.runId)
    const review = reviewTask(context, association.runId, binding.taskId, binding.attempts)
    completeReviewWithProse(
      context,
      review.id,
      'The review is complete with verdict approve.',
      'msg_without_commit'
    )

    const read = readIndependentObjectiveReview(context.db, {
      runId: association.runId,
      implementationTaskId: binding.taskId,
      implementationHeadSha: SHA,
      attempt: binding.attempts
    })
    expect(read.ok).toBe(false)
    if (!read.ok) {
      expect(read.message).toContain('review_report_refused')
    }
  })

  it('holds only the issue when a reused pull request cannot be retired', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const dispatch = vi.fn(async () => ({ ok: true as const, dispatchId: 'unused' }))
    const findOpenPullRequest = vi.fn(async () => ({
      ok: true as const,
      pullRequest: { number: 42, url: 'https://code.example.test/acme/miotsu/pull/42' }
    }))
    const executor = new MiotsuObjectiveExecutor(
      context.db,
      ports({ dispatch, findOpenPullRequest })
    )

    const advanced = await executor.advance(association, objectiveRecord)

    const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
    expect(advanced.paused).toBe(false)
    expect(advanced.dispatched).toEqual([])
    expect(dispatch).not.toHaveBeenCalled()
    expect(binding.dispatchId).toBeNull()
    expect(binding.paused).toBe(true)
    expect(binding.lastError).toContain('stale_pull_request')
    expect(binding.lastError).toContain('#42')
  })

  it('retires a reused pull request before dispatch instead of blocking the branch', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const dispatch = vi.fn(async (task: { taskId: string; issueId: number }) => {
      const created = createRootDispatch(context.db, task.taskId, `agent-${task.issueId}`)
      return { ok: true as const, dispatchId: created.id }
    })
    const findOpenPullRequest = vi.fn(async () => ({
      ok: true as const,
      pullRequest: { number: 42, url: 'https://code.example.test/acme/miotsu/pull/42' }
    }))
    const retireAttempt = vi.fn(async () => ({
      ok: true as const,
      closedPullRequest: true,
      resetBranch: true,
      baseSha: SHA
    }))
    const executor = new MiotsuObjectiveExecutor(
      context.db,
      ports({ dispatch, findOpenPullRequest, retireAttempt })
    )

    await executor.advance(association, objectiveRecord)

    const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
    expect(retireAttempt).toHaveBeenCalledWith(
      expect.objectContaining({
        issueId: 101,
        pullRequest: expect.objectContaining({ number: 42 })
      })
    )
    expect(dispatch).toHaveBeenCalled()
    expect(binding.paused).toBe(false)
    expect(binding.dispatchId).not.toBeNull()
  })

  it('advances the chain when a retry returns a pinned review', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
    completeTask(context, binding.taskId, { outcome: 'completed' })
    const dispatch = vi.fn(async (task: { taskId: string }) => {
      const created = createRootDispatch(context.db, task.taskId, 'reviewer-agent')
      return { ok: true as const, dispatchId: created.id }
    })
    const executor = new MiotsuObjectiveExecutor(context.db, ports({ dispatch }))

    await executor.advance(association, objectiveRecord)
    const first = latestReviewTask(context, association, binding.taskId)
    completeReviewWithProse(
      context,
      first.id,
      'The review is complete and looks good.',
      'msg_first_prose'
    )
    await executor.advance(association, objectiveRecord)

    const second = latestReviewTask(context, association, binding.taskId)
    completeReviewWithProse(
      context,
      second.id,
      exactBlock(objectiveReviewTaskNonce(second)!),
      'msg_second_ok'
    )
    const advanced = await executor.advance(association, objectiveRecord)

    expect(advanced.passedIssues).toEqual([101])
    expect(reviewTasksFor(context, association, binding.taskId)).toHaveLength(2)
  })
})

function advanceReviewAttempts(
  context: Awaited<ReturnType<typeof createObjectiveTestContext>>,
  association: MiotsuObjectiveRunAssociation,
  implementationTaskId: string
): number {
  return reviewTasksFor(context, association, implementationTaskId).length
}
