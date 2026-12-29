import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation
} from '../../../shared/miotsu/miotsu-objective-types'
import { observeWorkerEnd } from '../../runtime/orchestration/workers/lifecycle/worker-exit-observation'
import { reportWorkerModelWait } from '../../runtime/orchestration/workers/turn-stops/worker-model-wait-report'
import {
  sendWorkerReport,
  stopReportId
} from '../../runtime/orchestration/workers/turn-stops/worker-turn-stop-report'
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
import { readObjectiveReviewForProbe } from './miotsu-objective-review-provenance'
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
    id: `msg_rest_sequence_${dispatchId}`,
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

function workerDeps(context: TestContext) {
  return { getDb: () => context.db, isWaitingForMail: () => false, notify: () => {} }
}

describe('objective review recovery sequences', () => {
  it('refuses an echoed review template instead of treating it as an approval', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
    completeImplementation(context, binding.taskId, association.runId)
    const dispatch = dispatchReview(context, association.runId)
    const merge = vi.fn(async () => ({ ok: true as const, mergeSha: 'e'.repeat(40) }))
    const executor = new MiotsuObjectiveExecutor(context.db, ports({ dispatch, merge }))
    await executor.advance(association, objectiveRecord)

    const review = latestReviewTask(context, association, binding.taskId)
    recordStopReport(
      context,
      association,
      context.db.dispatches.getDispatchContext(review.id)!.id,
      context.db.tasks.getTask(review.id)!.spec
    )
    const advanced = await executor.advance(association, objectiveRecord)

    expect(advanced.passedIssues).toEqual([])
    expect(advanced.failedIssues).toEqual([])
    expect(merge).not.toHaveBeenCalled()
    expect(context.db.tasks.getTask(review.id)?.result).toContain('review_unavailable')
    expect(dispatch).toHaveBeenCalledTimes(2)
  })

  it('refuses the prompt example cropped without the issued nonce', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
    completeImplementation(context, binding.taskId, association.runId)
    const dispatch = dispatchReview(context, association.runId)
    const merge = vi.fn(async () => ({ ok: true as const, mergeSha: 'e'.repeat(40) }))
    const executor = new MiotsuObjectiveExecutor(context.db, ports({ dispatch, merge }))
    await executor.advance(association, objectiveRecord)

    const review = latestReviewTask(context, association, binding.taskId)
    const reviewDispatch = context.db.dispatches.getDispatchContext(review.id)!
    const lines = review.spec.split('\n')
    const start = lines.findIndex((line) => line.startsWith('For an approval with no findings'))
    const end = lines.indexOf(
      'Use approved-with-findings-resolved or changes_requested instead of approve when they apply.'
    )
    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)
    const excerpt = lines.slice(start, end).join('\n')
    expect(excerpt).not.toContain(objectiveReviewTaskNonce(review)!)
    expect(
      sendWorkerReport(
        context.db,
        { kind: 'local', dispatch: reviewDispatch },
        { from: 'reviewer', reason: 'needs-input', lastOutput: excerpt },
        stopReportId(reviewDispatch.id, 'permission-screen'),
        workerDeps(context)
      )
    ).toBe(true)

    const advanced = await executor.advance(association, objectiveRecord)
    expect(advanced.passedIssues).toEqual([])
    expect(advanced.failedIssues).toEqual([])
    expect(merge).not.toHaveBeenCalled()
  })

  it('refuses an incomplete block without findings and retries the review', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
    completeImplementation(context, binding.taskId, association.runId)
    const dispatch = dispatchReview(context, association.runId)
    const executor = new MiotsuObjectiveExecutor(context.db, ports({ dispatch }))
    await executor.advance(association, objectiveRecord)

    const review = latestReviewTask(context, association, binding.taskId)
    recordStopReport(
      context,
      association,
      context.db.dispatches.getDispatchContext(review.id)!.id,
      `Verdict: approve\nCommit: ${SHA}`
    )
    const advanced = await executor.advance(association, objectiveRecord)

    expect(advanced.passedIssues).toEqual([])
    expect(advanced.failedIssues).toEqual([])
    expect(context.db.tasks.getTask(review.id)?.result).toContain('review_unavailable')
    expect(dispatch).toHaveBeenCalledTimes(2)
  })

  it('counts confirmed process exits without a verdict against the review bound', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
    completeImplementation(context, binding.taskId, association.runId)
    const dispatch = dispatchReview(context, association.runId)
    const executor = new MiotsuObjectiveExecutor(context.db, ports({ dispatch }))
    let advanced = await executor.advance(association, objectiveRecord)
    for (let count = 1; count <= MAX_OBJECTIVE_REVIEW_ATTEMPTS; count += 1) {
      const review = latestReviewTask(context, association, binding.taskId)
      observeWorkerEnd(
        context.db,
        'test-runtime',
        context.db.dispatches.getDispatchContext(review.id)!,
        {
          error: 'process ended',
          options: { workerProcessExited: true },
          processExited: true,
          gone: { reason: 'exited', lastOutput: undefined },
          fence: `exit-${count}`,
          from: 'reviewer'
        },
        workerDeps(context)
      )
      advanced = await executor.advance(association, objectiveRecord)
    }

    expect(advanced.pausedIssues).toEqual([101])
    const after = context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 101)!
    expect(after.paused).toBe(true)
    expect(after.lastError).toContain('review_attempts_exhausted')
    expect(after.lastError).toContain('review_unavailable')
    expect(dispatch).toHaveBeenCalledTimes(MAX_OBJECTIVE_REVIEW_ATTEMPTS)
  })

  it('leaves a live model retry notice open instead of settling the review', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
    completeImplementation(context, binding.taskId, association.runId)
    const dispatch = dispatchReview(context, association.runId)
    const executor = new MiotsuObjectiveExecutor(context.db, ports({ dispatch }))
    await executor.advance(association, objectiveRecord)

    const review = latestReviewTask(context, association, binding.taskId)
    const reviewDispatch = context.db.dispatches.getDispatchContext(review.id)!
    expect(
      reportWorkerModelWait(
        context.db,
        { kind: 'local', dispatch: reviewDispatch },
        { from: 'reviewer', kind: 'retrying', stretchKey: 'first' },
        workerDeps(context)
      )
    ).toBe(true)

    const advanced = await executor.advance(association, objectiveRecord)

    expect(advanced.passedIssues).toEqual([])
    expect(advanced.failedIssues).toEqual([])
    expect(context.db.tasks.getTask(review.id)?.status).toBe('dispatched')
    expect(dispatch).toHaveBeenCalledTimes(1)
  })

  it('re-reads the probe after recovering a printed verdict instead of failing the issue', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
    completeImplementation(context, binding.taskId, association.runId)
    const dispatch = dispatchReview(context, association.runId)
    let arrive: (() => void) | undefined
    const probe = vi.fn(async () => {
      const review = readObjectiveReviewForProbe(context.db, {
        runId: association.runId,
        implementationTaskId: binding.taskId,
        implementationHeadSha: SHA,
        attempt: binding.attempts
      })
      if (!review.ok) {
        throw new Error(review.message)
      }
      arrive?.()
      arrive = undefined
      return {
        issuePresent: true,
        issueIdentifier: 'MKT-101',
        repositoryState: 'clean' as const,
        headSha: SHA,
        evidence: observed(101, { review: review.review })
      }
    })
    const merge = vi.fn(async () => ({ ok: true as const, mergeSha: 'e'.repeat(40) }))
    const executor = new MiotsuObjectiveExecutor(context.db, ports({ dispatch, probe, merge }))
    await executor.advance(association, objectiveRecord)

    const review = latestReviewTask(context, association, binding.taskId)
    const reviewDispatch = context.db.dispatches.getDispatchContext(review.id)!
    arrive = () =>
      recordStopReport(
        context,
        association,
        reviewDispatch.id,
        exactBlock(objectiveReviewTaskNonce(review)!)
      )

    const advanced = await executor.advance(association, objectiveRecord)

    expect(advanced.failedIssues).toEqual([])
    expect(advanced.passedIssues).toEqual([101])
    expect(merge).toHaveBeenCalledTimes(1)
  })
})
