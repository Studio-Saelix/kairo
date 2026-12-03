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
import { readIndependentObjectiveReview } from './miotsu-objective-review-provenance'
import {
  MAX_OBJECTIVE_REVIEW_ATTEMPTS,
  reviewTaskReviewAttempt
} from './miotsu-objective-review-task'

let cleanup: (() => Promise<void>) | null = null

afterEach(async () => {
  await cleanup?.()
  cleanup = null
})

type TestContext = Awaited<ReturnType<typeof createObjectiveTestContext>>

const EXACT_BLOCK_IN_PROSE = [
  'The review is complete.',
  '',
  'Verdict: approve',
  `Commit: ${SHA}`,
  'Findings:',
  '```json',
  '[]',
  '```'
].join('\n')

async function startedObjective(): Promise<{
  context: TestContext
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

function completeImplementation(context: TestContext, taskId: string, runId: string): void {
  context.db.createStartingWorkerDispatch({
    taskId,
    taskRunId: runId,
    creator: { kind: 'system' },
    maxDepth: 10,
    startOptions: { agent: 'codex' }
  })
  context.db.completeActiveDispatchesForTask(taskId)
  context.db.updateTaskStatus(taskId, 'completed', JSON.stringify({ outcome: 'completed' }))
}

function dispatchReview(context: TestContext, runId: string) {
  return vi.fn(async (task: { taskId: string; issueId: number }) => {
    const started = context.db.createStartingWorkerDispatch({
      taskId: task.taskId,
      taskRunId: runId,
      creator: { kind: 'system' },
      maxDepth: 10,
      startOptions: { agent: 'claude' }
    })
    context.db.markWorkerDispatchReady(started.dispatch.id)
    return { ok: true as const, dispatchId: started.dispatch.id }
  })
}

function latestReviewTask(
  context: TestContext,
  association: MiotsuObjectiveRunAssociation,
  implementationTaskId: string
) {
  return context.db
    .listTasks({ runId: association.runId })
    .filter((task) => task.parent_id === implementationTaskId)
    .sort((left, right) => reviewTaskReviewAttempt(left) - reviewTaskReviewAttempt(right))
    .at(-1)!
}

function recordStopReport(
  context: TestContext,
  association: MiotsuObjectiveRunAssociation,
  dispatchId: string,
  output: string
): void {
  const dispatch = context.db.getDispatchContextById(dispatchId)!
  context.db.insertMessage({
    id: `msg_rest_test_${dispatchId}`,
    from: dispatch.assignee_handle ?? `dispatch:${dispatchId}`,
    to: `run:${association.runId}`,
    subject: 'Worker stopped without reporting',
    body: [
      `Worker ended its turn without sending worker_done for task ${dispatch.task_id}.`,
      'Last output:',
      output,
      `Full output: orchestration worker-read --dispatch ${dispatchId}`
    ].join('\n'),
    type: 'escalation',
    runId: association.runId,
    senderDispatchId: dispatchId
  })
}

function expireDispatch(context: TestContext, taskId: string): void {
  const dispatch = context.db.getDispatchContext(taskId)!
  context.db.db
    .prepare('UPDATE dispatch_contexts SET created_at = ? WHERE id = ?')
    .run('2000-01-01 00:00:00', dispatch.id)
}

describe('objective review without worker_done', () => {
  it('consumes a verdict printed before the worker stopped without reporting', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
    completeImplementation(context, binding.taskId, association.runId)
    const dispatch = dispatchReview(context, association.runId)
    const executor = new MiotsuObjectiveExecutor(context.db, ports({ dispatch }))

    await executor.advance(association, objectiveRecord)
    const review = latestReviewTask(context, association, binding.taskId)
    const reviewDispatch = context.db.getDispatchContext(review.id)!
    recordStopReport(context, association, reviewDispatch.id, EXACT_BLOCK_IN_PROSE)

    const advanced = await executor.advance(association, objectiveRecord)

    expect(advanced.passedIssues).toEqual([101])
    expect(context.db.getTask(review.id)?.status).toBe('completed')
    expect(
      context.db
        .listTasks({ runId: association.runId })
        .filter((task) => task.parent_id === binding.taskId)
    ).toHaveLength(1)
    const read = readIndependentObjectiveReview(context.db, {
      runId: association.runId,
      implementationTaskId: binding.taskId,
      implementationHeadSha: SHA,
      attempt: binding.attempts
    })
    expect(read.ok).toBe(true)
    if (read.ok) {
      expect(read.review.verdict).toBe('approve')
      expect(read.review.reviewer).toBe('claude')
      expect(read.review.findingsRecorded).toBe(true)
    }
  })

  it('retries a printed prose report that has no pinned verdict', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
    completeImplementation(context, binding.taskId, association.runId)
    const dispatch = dispatchReview(context, association.runId)
    const executor = new MiotsuObjectiveExecutor(context.db, ports({ dispatch }))

    await executor.advance(association, objectiveRecord)
    const first = latestReviewTask(context, association, binding.taskId)
    const firstDispatch = context.db.getDispatchContext(first.id)!
    recordStopReport(
      context,
      association,
      firstDispatch.id,
      'The review is complete and looks good.'
    )

    const advanced = await executor.advance(association, objectiveRecord)

    expect(advanced.passedIssues).toEqual([])
    expect(advanced.failedIssues).toEqual([])
    expect(dispatch).toHaveBeenCalledTimes(2)
    expect(context.db.getTask(first.id)?.status).toBe('failed')
    expect(context.db.getTask(first.id)?.result).toContain('review_unavailable')
    expect(latestReviewTask(context, association, binding.taskId).id).not.toBe(first.id)
  })

  it('times a silent dispatch out and pauses at the review bound instead of hanging', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
    completeImplementation(context, binding.taskId, association.runId)
    const dispatch = dispatchReview(context, association.runId)
    const executor = new MiotsuObjectiveExecutor(context.db, ports({ dispatch }))

    let advanced = await executor.advance(association, objectiveRecord)
    for (let attempt = 1; attempt <= MAX_OBJECTIVE_REVIEW_ATTEMPTS; attempt += 1) {
      const review = latestReviewTask(context, association, binding.taskId)
      expireDispatch(context, review.id)
      advanced = await executor.advance(association, objectiveRecord)
    }

    expect(advanced.pausedIssues).toEqual([101])
    const after = context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 101)!
    expect(after.paused).toBe(true)
    expect(after.lastError).toContain('review_attempts_exhausted')
    expect(after.lastError).toContain('review_timeout')
    expect(dispatch).toHaveBeenCalledTimes(MAX_OBJECTIVE_REVIEW_ATTEMPTS)
  })
})
