import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  MiotsuObjectiveIssueBinding,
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
  observed,
  ports
} from './miotsu-objective-executor-test-data'
import {
  readIndependentObjectiveReview,
  readObjectiveReviewForProbe
} from './miotsu-objective-review-provenance'
import {
  MAX_OBJECTIVE_REVIEW_ATTEMPTS,
  objectiveReviewTaskNonce,
  reviewTaskReviewAttempt
} from './miotsu-objective-review-task'

let cleanup: (() => Promise<void>) | null = null

afterEach(async () => {
  await cleanup?.()
  cleanup = null
})

type TestContext = Awaited<ReturnType<typeof createObjectiveTestContext>>

function exactBlock(nonce: string, headSha = SHA): string {
  return [
    'The review is complete.',
    '',
    'Verdict: approve',
    `Commit: ${headSha}`,
    `Nonce: ${nonce}`,
    'Findings:',
    '```json',
    '[]',
    '```'
  ].join('\n')
}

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
  context.db.workerStarts.createStartingWorkerDispatch({
    taskId,
    taskRunId: runId,
    creator: { kind: 'system' },
    maxDepth: 10,
    startOptions: { agent: 'codex' }
  })
  context.db.dispatchCompletion.completeActiveDispatchesForTask(taskId)
  context.db.taskStatus.updateTaskStatus(
    taskId,
    'completed',
    JSON.stringify({ outcome: 'completed' })
  )
}

function dispatchReview(context: TestContext, runId: string) {
  return vi.fn(async (task: { taskId: string; issueId: number }) => {
    const started = context.db.workerStarts.createStartingWorkerDispatch({
      taskId: task.taskId,
      taskRunId: runId,
      creator: { kind: 'system' },
      maxDepth: 10,
      startOptions: { agent: 'claude' }
    })
    context.db.workerDispatches.markWorkerDispatchReady(started.dispatch.id)
    return { ok: true as const, dispatchId: started.dispatch.id }
  })
}

function latestReviewTask(
  context: TestContext,
  association: MiotsuObjectiveRunAssociation,
  implementationTaskId: string
) {
  return context.db.tasks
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
  const dispatch = context.db.dispatches.getDispatchContextById(dispatchId)!
  context.db.messages.insertMessage({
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
  const dispatch = context.db.dispatches.getDispatchContext(taskId)!
  context.db.db
    .prepare('UPDATE dispatch_contexts SET created_at = ? WHERE id = ?')
    .run('2000-01-01 00:00:00', dispatch.id)
}

function probeReadingHead(
  context: TestContext,
  association: MiotsuObjectiveRunAssociation,
  binding: MiotsuObjectiveIssueBinding,
  head: () => string
) {
  return vi.fn(async () => {
    const current = head()
    const review = readObjectiveReviewForProbe(context.db, {
      runId: association.runId,
      implementationTaskId: binding.taskId,
      implementationHeadSha: current,
      attempt: binding.attempts
    })
    if (!review.ok) {
      throw new Error(review.message)
    }
    return {
      issuePresent: true,
      issueIdentifier: 'MKT-101',
      repositoryState: 'clean' as const,
      headSha: current,
      evidence: JSON.parse(
        JSON.stringify(observed(101, { review: review.review })).replaceAll(SHA, current)
      )
    }
  })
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
    const reviewDispatch = context.db.dispatches.getDispatchContext(review.id)!
    recordStopReport(
      context,
      association,
      reviewDispatch.id,
      exactBlock(objectiveReviewTaskNonce(review)!)
    )

    const advanced = await executor.advance(association, objectiveRecord)

    expect(advanced.passedIssues).toEqual([101])
    expect(context.db.tasks.getTask(review.id)?.status).toBe('completed')
    expect(
      context.db.tasks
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
    const firstDispatch = context.db.dispatches.getDispatchContext(first.id)!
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
    expect(context.db.tasks.getTask(first.id)?.status).toBe('failed')
    expect(context.db.tasks.getTask(first.id)?.result).toContain('review_unavailable')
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

  it('re-probes and re-pins a head that moved before the first probe, then passes', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
    completeImplementation(context, binding.taskId, association.runId)
    const dispatch = dispatchReview(context, association.runId)
    let head = SHA
    const probe = probeReadingHead(context, association, binding, () => head)
    const merge = vi.fn(async () => ({ ok: true as const, mergeSha: 'e'.repeat(40) }))
    const executor = new MiotsuObjectiveExecutor(context.db, ports({ dispatch, probe, merge }))

    await executor.advance(association, objectiveRecord)
    const first = latestReviewTask(context, association, binding.taskId)
    recordStopReport(
      context,
      association,
      context.db.dispatches.getDispatchContext(first.id)!.id,
      exactBlock(objectiveReviewTaskNonce(first)!)
    )
    const moved = 'd'.repeat(40)
    head = moved

    let advanced = await executor.advance(association, objectiveRecord)
    expect(advanced.passedIssues).toEqual([])
    expect(advanced.failedIssues).toEqual([])
    expect(dispatch).toHaveBeenCalledTimes(2)
    const second = latestReviewTask(context, association, binding.taskId)
    expect(second.id).not.toBe(first.id)
    expect(second.spec).toContain(`head=${moved}`)

    recordStopReport(
      context,
      association,
      context.db.dispatches.getDispatchContext(second.id)!.id,
      exactBlock(objectiveReviewTaskNonce(second)!, moved)
    )
    advanced = await executor.advance(association, objectiveRecord)
    expect(advanced.passedIssues).toEqual([101])
    expect(merge).toHaveBeenCalledTimes(1)
  })

  it('fails with the head-move reason once the review bound is exhausted', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
    completeImplementation(context, binding.taskId, association.runId)
    const dispatch = dispatchReview(context, association.runId)
    let head = SHA
    const probe = probeReadingHead(context, association, binding, () => head)
    const executor = new MiotsuObjectiveExecutor(context.db, ports({ dispatch, probe }))

    let advanced = await executor.advance(association, objectiveRecord)
    for (const moved of ['d'.repeat(40), 'e'.repeat(40), 'f'.repeat(40)]) {
      const review = latestReviewTask(context, association, binding.taskId)
      recordStopReport(
        context,
        association,
        context.db.dispatches.getDispatchContext(review.id)!.id,
        exactBlock(objectiveReviewTaskNonce(review)!, head)
      )
      head = moved
      advanced = await executor.advance(association, objectiveRecord)
    }

    expect(advanced.failedIssues).toEqual([101])
    expect(advanced.pausedIssues).toEqual([])
    const after = context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 101)!
    expect(after.lastError).toContain('review_head_moved')
    expect(dispatch).toHaveBeenCalledTimes(MAX_OBJECTIVE_REVIEW_ATTEMPTS)
  })
})
