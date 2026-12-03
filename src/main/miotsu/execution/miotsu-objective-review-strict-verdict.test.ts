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
import { recoverPrintedObjectiveReview } from './miotsu-objective-review-recovery'
import {
  MAX_OBJECTIVE_REVIEW_ATTEMPTS,
  objectiveReviewTaskNonce,
  reviewTaskReviewAttempt
} from './miotsu-objective-review-task'
import { parseObjectiveReviewVerdictText } from './miotsu-objective-review-verdict-text'

type TestContext = Awaited<ReturnType<typeof createObjectiveTestContext>>

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
})

async function startedObjective(): Promise<{
  context: TestContext
  association: MiotsuObjectiveRunAssociation
  objective: MiotsuObjectiveRecord
}> {
  const context = await createObjectiveTestContext({ objective: objective() })
  cleanups.push(context.cleanup)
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
  return vi.fn(async (task: { taskId: string }) => {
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
    id: `msg_rest_strict_${dispatchId}`,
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

function block(nonce: string, findings = '[]', commit = SHA, verdict = 'approve'): string {
  return [
    'The review is complete.',
    '',
    `Verdict: ${verdict}`,
    `Commit: ${commit}`,
    `Nonce: ${nonce}`,
    'Findings:',
    '```json',
    findings,
    '```'
  ].join('\n')
}

function completeReview(context: TestContext, reviewId: string, body: string): void {
  context.db.completeActiveDispatchesForTask(reviewId)
  const nonce = objectiveReviewTaskNonce(context.db.getTask(reviewId)!)!
  const withNonce = /^[ \t]*nonce[ \t]*:/im.test(body) ? body : `${body}\nNonce: ${nonce}`
  context.db.updateTaskStatus(
    reviewId,
    'completed',
    JSON.stringify({
      provenance: 'worker_report',
      outcome: 'completed',
      messageId: `msg_strict_${reviewId}`,
      subject: 'Review done',
      body: withNonce
    })
  )
}

function readReview(
  context: TestContext,
  association: MiotsuObjectiveRunAssociation,
  implementationTaskId: string,
  attempt: number
) {
  return readIndependentObjectiveReview(context.db, {
    runId: association.runId,
    implementationTaskId,
    implementationHeadSha: SHA,
    attempt
  })
}

async function reviewOnNormalPath(body: (nonce: string) => string) {
  const { context, association, objective: objectiveRecord } = await startedObjective()
  const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
  completeImplementation(context, binding.taskId, association.runId)
  const executor = new MiotsuObjectiveExecutor(
    context.db,
    ports({ dispatch: dispatchReview(context, association.runId) })
  )
  await executor.advance(association, objectiveRecord)
  const review = latestReviewTask(context, association, binding.taskId)
  completeReview(context, review.id, body(objectiveReviewTaskNonce(review)!))
  return readReview(context, association, binding.taskId, binding.attempts)
}

async function reviewOnRecoveryPath(body: (nonce: string) => string) {
  const { context, association, objective: objectiveRecord } = await startedObjective()
  const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
  completeImplementation(context, binding.taskId, association.runId)
  const executor = new MiotsuObjectiveExecutor(
    context.db,
    ports({ dispatch: dispatchReview(context, association.runId) })
  )
  await executor.advance(association, objectiveRecord)
  const review = latestReviewTask(context, association, binding.taskId)
  recordStopReport(
    context,
    association,
    context.db.getDispatchContext(review.id)!.id,
    body(objectiveReviewTaskNonce(review)!)
  )
  const recovered = recoverPrintedObjectiveReview(context.db, {
    runId: association.runId,
    implementationTaskId: binding.taskId,
    attempt: binding.attempts
  })
  return { recovered, read: readReview(context, association, binding.taskId, binding.attempts) }
}

describe('objective review strict verdict block', () => {
  it('refuses a fenced object on both the normal and recovery paths', async () => {
    const objectBody = (nonce: string) => block(nonce, '{"findings":[]}')

    const normal = await reviewOnNormalPath(objectBody)
    expect(normal.ok).toBe(false)
    if (!normal.ok) {
      expect(normal.message).toContain('review_report_refused')
    }

    const recovery = await reviewOnRecoveryPath(objectBody)
    expect(recovery.recovered).toBe(false)
    expect(recovery.read.ok).toBe(false)
  })

  it('refuses a short or upper-case commit', () => {
    const nonce = 'abcd1234'
    const messageId = 'msg_strict_commit'
    expect(parseObjectiveReviewVerdictText(block(nonce), messageId, SHA, nonce)).not.toBeNull()
    expect(
      parseObjectiveReviewVerdictText(block(nonce, '[]', SHA.slice(0, 7)), messageId, SHA, nonce)
    ).toBeNull()
    expect(
      parseObjectiveReviewVerdictText(block(nonce, '[]', SHA.toUpperCase()), messageId, SHA, nonce)
    ).toBeNull()
  })

  it('accepts a valid findings array on both paths', async () => {
    const validBody = (nonce: string) => block(nonce)

    const normal = await reviewOnNormalPath(validBody)
    expect(normal.ok).toBe(true)
    if (normal.ok) {
      expect(normal.review.verdict).toBe('approve')
      expect(normal.review.findingsRecorded).toBe(true)
      expect(normal.review.findings).toEqual([])
    }

    const recovery = await reviewOnRecoveryPath(validBody)
    expect(recovery.recovered).toBe(true)
    expect(recovery.read.ok).toBe(true)
    if (recovery.read.ok) {
      expect(recovery.read.review.verdict).toBe('approve')
      expect(recovery.read.review.findingsRecorded).toBe(true)
      expect(recovery.read.review.findings).toEqual([])
    }
  })

  it('retries an incomplete normal report to the bound and pauses with the named reason', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
    completeImplementation(context, binding.taskId, association.runId)
    const dispatch = dispatchReview(context, association.runId)
    const executor = new MiotsuObjectiveExecutor(context.db, ports({ dispatch }))

    let advanced = await executor.advance(association, objectiveRecord)
    for (let attempt = 1; attempt <= MAX_OBJECTIVE_REVIEW_ATTEMPTS; attempt += 1) {
      const review = latestReviewTask(context, association, binding.taskId)
      completeReview(context, review.id, `Verdict: approve\nCommit: ${SHA}`)
      advanced = await executor.advance(association, objectiveRecord)
    }

    expect(advanced.pausedIssues).toEqual([101])
    const after = context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 101)!
    expect(after.paused).toBe(true)
    expect(after.lastError).toContain('review_attempts_exhausted')
    expect(after.lastError).toContain('review_report_refused')
    expect(dispatch).toHaveBeenCalledTimes(MAX_OBJECTIVE_REVIEW_ATTEMPTS)
  })

  it('gives the same verdict on both paths for the same body', async () => {
    const bodies: readonly (readonly [string, (nonce: string) => string])[] = [
      ['valid array', (nonce) => block(nonce)],
      ['fenced object', (nonce) => block(nonce, '{"findings":[]}')],
      ['missing findings', (nonce) => `Verdict: approve\nCommit: ${SHA}\nNonce: ${nonce}`],
      ['short commit', (nonce) => block(nonce, '[]', SHA.slice(0, 7))]
    ]
    for (const [label, body] of bodies) {
      const normal = await reviewOnNormalPath(body)
      const recovery = await reviewOnRecoveryPath(body)
      expect(normal.ok, label).toBe(recovery.read.ok)
      expect(recovery.recovered, label).toBe(normal.ok)
      if (normal.ok && recovery.read.ok) {
        expect(recovery.read.review.verdict, label).toBe(normal.review.verdict)
        expect(recovery.read.review.findings, label).toEqual(normal.review.findings)
      }
    }
  })
})
