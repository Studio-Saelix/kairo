import { afterEach, describe, expect, it } from 'vitest'
import type {
  MiotsuObjectiveIssueBinding,
  MiotsuObjectiveObservedReview,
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
  observed,
  objective,
  ports,
  completeObjectiveReview
} from './miotsu-objective-executor-test-data'
import { readIndependentObjectiveReview } from './miotsu-objective-review-provenance'
import { objectiveReviewTaskNonce, objectiveReviewTaskSpec } from './miotsu-objective-review-task'
import { evaluateMiotsuObjectiveIssueGate } from './miotsu-objective-gate'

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

function reviewTask(
  context: Awaited<ReturnType<typeof createObjectiveTestContext>>,
  runId: string,
  implementationTaskId: string,
  attempt: number
) {
  return context.db.createTask({
    runId,
    parentId: implementationTaskId,
    spec: objectiveReviewTaskSpec({
      objectiveId: 'obj-review-test',
      revision: 1,
      issueId: 101,
      issueIdentifier: 'MKT-101',
      attempt,
      headSha: SHA,
      repository: 'acme/miotsu',
      branch: BRANCH,
      baseBranch: 'main'
    })
  })
}

function completeReview(
  context: Awaited<ReturnType<typeof createObjectiveTestContext>>,
  reviewId: string,
  body: string,
  messageId: string
): void {
  const dispatch = context.db.createStartingWorkerDispatch({
    taskId: reviewId,
    taskRunId: context.db.getTask(reviewId)!.run_id,
    creator: { kind: 'system' },
    maxDepth: 10,
    startOptions: { agent: 'claude' }
  })
  context.db.abandonWorkerDispatch(dispatch.dispatch.id, 'test-runtime')
  const nonce = objectiveReviewTaskNonce(context.db.getTask(reviewId)!)
  const withNonce =
    nonce === null || /^[ \t]*nonce[ \t]*:/im.test(body) ? body : `${body}\nNonce: ${nonce}`
  context.db.updateTaskStatus(
    reviewId,
    'completed',
    JSON.stringify({
      provenance: 'worker_report',
      outcome: 'completed',
      messageId,
      subject: 'Review done',
      body: withNonce
    })
  )
}

function complete(
  context: Awaited<ReturnType<typeof createObjectiveTestContext>>,
  taskId: string
): void {
  context.db.updateTaskStatus(taskId, 'completed', JSON.stringify({ outcome: 'completed' }))
  const binding = context.db.getMiotsuObjectiveIssueBindingByTask(taskId)
  if (binding !== null) {
    completeObjectiveReview(context, binding, taskId)
  }
}

async function reviewWithProse(body: string, messageId: string) {
  const { context, association, objective: objectiveRecord } = await startedObjective()
  const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
  const dispatch = context.db.createStartingWorkerDispatch({
    taskId: binding.taskId,
    taskRunId: association.runId,
    creator: { kind: 'system' },
    maxDepth: 10,
    startOptions: { agent: 'codex' }
  })
  context.db.abandonWorkerDispatch(dispatch.dispatch.id, 'test-runtime')
  const review = reviewTask(context, association.runId, binding.taskId, binding.attempts)
  completeReview(context, review.id, body, messageId)
  const read = readIndependentObjectiveReview(context.db, {
    runId: association.runId,
    implementationTaskId: binding.taskId,
    implementationHeadSha: SHA,
    attempt: binding.attempts
  })
  return { context, association, objectiveRecord, binding, read }
}

function evaluateGate(
  association: MiotsuObjectiveRunAssociation,
  objectiveRecord: MiotsuObjectiveRecord,
  binding: MiotsuObjectiveIssueBinding,
  review: MiotsuObjectiveObservedReview
) {
  return evaluateMiotsuObjectiveIssueGate({
    objective: objectiveRecord,
    claim: {
      claimId: association.claimId ?? 'claim',
      objectiveId: objectiveRecord.objectiveId,
      revision: objectiveRecord.revision,
      graphVersion: objectiveRecord.document.graphVersion,
      consumerId: 'kairo',
      executionRef: association.executionRef,
      branch: association.branch,
      executionTarget: 'interactive',
      state: 'started',
      active: true,
      claimedAt: '2026-12-02T08:00:00Z',
      expiresAt: '2026-12-03T08:00:00Z',
      version: 1
    },
    binding,
    dependencies: new Map(),
    snapshot: {
      issuePresent: true,
      issueIdentifier: 'MKT-101',
      repositoryState: 'clean',
      headSha: SHA,
      evidence: observed(101, { review })
    },
    allowMissingMerge: true
  })
}

describe('objective review finding formats', () => {
  it('does not drop a finding written in any common prose format and never trusts prose', async () => {
    const { context, association } = await startedObjective()
    const runId = association.runId
    const implementation = context.db.createTask({ spec: 'Implement it', runId })
    const implementationDispatch = context.db.createStartingWorkerDispatch({
      taskId: implementation.id,
      taskRunId: runId,
      creator: { kind: 'system' },
      maxDepth: 10,
      startOptions: { agent: 'codex' }
    })
    context.db.abandonWorkerDispatch(implementationDispatch.dispatch.id, 'test-runtime')
    context.db.updateTaskStatus(
      implementation.id,
      'completed',
      JSON.stringify({ outcome: 'completed' })
    )
    const formats: readonly (readonly [string, string, 'blocking' | 'non_blocking'])[] = [
      ['bold', '**F1** blocking open: Not fixed', 'blocking'],
      ['numbered', '1. F1 blocking open: Not fixed', 'blocking'],
      ['em dash', 'F1 blocking — open: Not fixed', 'blocking'],
      ['code', '`F1` blocking open: Not fixed', 'blocking'],
      ['parenthesized', 'F1 (blocking) — open: Not fixed', 'blocking'],
      ['bracketed bullet', '- [F1] blocking open: Not fixed', 'blocking'],
      ['bracketed severity', '- [blocking] F1 Not fixed', 'blocking'],
      ['fenced', '```\nF1 blocking open: Not fixed\n```', 'blocking'],
      ['separated', 'F1 — blocking, open: Not fixed', 'blocking'],
      ['non blocking', 'F1 non_blocking open: Needs a rename', 'non_blocking']
    ]
    for (const [index, [label, line, severity]] of formats.entries()) {
      const review = reviewTask(context, runId, implementation.id, index)
      completeReview(
        context,
        review.id,
        `Verdict: approve\nCommit: ${SHA}\n${line}`,
        `msg_format_${index}`
      )
      const read = readIndependentObjectiveReview(context.db, {
        runId,
        implementationTaskId: implementation.id,
        implementationHeadSha: SHA,
        attempt: index
      })
      expect(read.ok, label).toBe(true)
      if (read.ok) {
        expect(read.review.findingsRecorded, label).toBe(false)
        expect(read.review.findings, label).toEqual(
          expect.arrayContaining([expect.objectContaining({ id: 'F1', severity, status: 'open' })])
        )
      }
    }
  })

  it('accepts an approval only when the reviewer records the structured findings array', async () => {
    const { context, association } = await startedObjective()
    const runId = association.runId
    const implementation = context.db.createTask({ spec: 'Implement it', runId })
    const implementationDispatch = context.db.createStartingWorkerDispatch({
      taskId: implementation.id,
      taskRunId: runId,
      creator: { kind: 'system' },
      maxDepth: 10,
      startOptions: { agent: 'codex' }
    })
    context.db.abandonWorkerDispatch(implementationDispatch.dispatch.id, 'test-runtime')
    context.db.updateTaskStatus(
      implementation.id,
      'completed',
      JSON.stringify({ outcome: 'completed' })
    )
    const review = reviewTask(context, runId, implementation.id, 0)
    completeReview(
      context,
      review.id,
      ['Verdict: approve', `Commit: ${SHA}`, '```json', '{"findings":[]}', '```'].join('\n'),
      'msg_structured'
    )
    const read = readIndependentObjectiveReview(context.db, {
      runId,
      implementationTaskId: implementation.id,
      implementationHeadSha: SHA,
      attempt: 0
    })
    expect(read.ok).toBe(true)
    if (read.ok) {
      expect(read.review.findingsRecorded).toBe(true)
      expect(read.review.findings).toEqual([])
    }

    const blockingReview = reviewTask(context, runId, implementation.id, 1)
    completeReview(
      context,
      blockingReview.id,
      [
        'Verdict: approve',
        `Commit: ${SHA}`,
        '```json',
        '[{"id":"F1","severity":"blocking","status":"open","text":"Not fixed"}]',
        '```'
      ].join('\n'),
      'msg_structured_blocking'
    )
    const blocked = readIndependentObjectiveReview(context.db, {
      runId,
      implementationTaskId: implementation.id,
      implementationHeadSha: SHA,
      attempt: 1
    })
    expect(blocked.ok).toBe(true)
    if (blocked.ok) {
      expect(blocked.review.findingsRecorded).toBe(true)
      expect(blocked.review.findings).toEqual([
        expect.objectContaining({ id: 'F1', severity: 'blocking', status: 'open' })
      ])
    }
  })

  it('refuses an approval whose body only says no blocking findings', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
    const implementationDispatch = context.db.createStartingWorkerDispatch({
      taskId: binding.taskId,
      taskRunId: association.runId,
      creator: { kind: 'system' },
      maxDepth: 10,
      startOptions: { agent: 'codex' }
    })
    context.db.abandonWorkerDispatch(implementationDispatch.dispatch.id, 'test-runtime')
    const review = reviewTask(context, association.runId, binding.taskId, binding.attempts)
    completeReview(
      context,
      review.id,
      `Verdict: approve\nCommit: ${SHA}\nNo blocking findings.`,
      'msg_unrecorded'
    )
    const read = readIndependentObjectiveReview(context.db, {
      runId: association.runId,
      implementationTaskId: binding.taskId,
      implementationHeadSha: SHA,
      attempt: binding.attempts
    })
    expect(read.ok).toBe(true)
    if (!read.ok) {
      return
    }
    expect(read.review.findingsRecorded).toBe(false)
    const evaluation = evaluateMiotsuObjectiveIssueGate({
      objective: objectiveRecord,
      claim: {
        claimId: association.claimId ?? 'claim',
        objectiveId: objectiveRecord.objectiveId,
        revision: objectiveRecord.revision,
        graphVersion: objectiveRecord.document.graphVersion,
        consumerId: 'kairo',
        executionRef: association.executionRef,
        branch: association.branch,
        executionTarget: 'interactive',
        state: 'started',
        active: true,
        claimedAt: '2026-12-02T08:00:00Z',
        expiresAt: '2026-12-03T08:00:00Z',
        version: 1
      },
      binding,
      dependencies: new Map(),
      snapshot: {
        issuePresent: true,
        issueIdentifier: 'MKT-101',
        repositoryState: 'clean',
        headSha: SHA,
        evidence: observed(101, { review: read.review })
      }
    })
    expect(evaluation.ok).toBe(false)
    if (!evaluation.ok) {
      expect(evaluation.code).toBe('review_unrecorded')
    }
  })

  it('does not resolve an open review finding when the verdict approves', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const runId = association.runId
    const implementation = context.db.createTask({ spec: 'Implement it', runId })
    const implementationDispatch = context.db.createStartingWorkerDispatch({
      taskId: implementation.id,
      taskRunId: runId,
      creator: { kind: 'system' },
      maxDepth: 10,
      startOptions: { agent: 'codex' }
    })
    context.db.abandonWorkerDispatch(implementationDispatch.dispatch.id, 'test-runtime')
    complete(context, implementation.id)
    const review = reviewTask(context, runId, implementation.id, 0)
    const reviewDispatch = context.db.createStartingWorkerDispatch({
      taskId: review.id,
      taskRunId: runId,
      creator: { kind: 'system' },
      maxDepth: 10,
      startOptions: { agent: 'claude' }
    })
    context.db.abandonWorkerDispatch(reviewDispatch.dispatch.id, 'test-runtime')
    context.db.updateTaskStatus(
      review.id,
      'completed',
      JSON.stringify({
        review: {
          verdict: 'approve',
          headSha: SHA,
          ref: 'https://code.example.test/review/3',
          nonce: objectiveReviewTaskNonce(review)
        },
        findings: [{ id: 'F1', severity: 'blocking', status: 'open', summary: 'Not fixed' }]
      })
    )
    const read = readIndependentObjectiveReview(context.db, {
      runId,
      implementationTaskId: implementation.id,
      implementationHeadSha: SHA,
      attempt: 0
    })
    expect(read.ok).toBe(true)
    if (read.ok) {
      expect(read.review.findings[0]?.status).toBe('open')
    }

    const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
    complete(context, binding.taskId)
    const executor = new MiotsuObjectiveExecutor(
      context.db,
      ports({
        probe: async () => ({
          issuePresent: true,
          issueIdentifier: 'MKT-101',
          repositoryState: 'clean',
          headSha: SHA,
          evidence: observed(101, {
            review: {
              verdict: 'approve',
              ref: 'https://code.example.test/review/3',
              findingsRecorded: true,
              findings: [{ id: 'F1', severity: 'blocking', status: 'open', summary: 'Not fixed' }]
            }
          })
        })
      })
    )
    const advanced = await executor.advance(association, objectiveRecord)
    expect(advanced.failedIssues).toEqual([101])
    expect(context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 101)?.gateState).toBe(
      'failed'
    )
  })

  it('blocks when an empty structured array hides a prose blocking finding', async () => {
    const scenario = await reviewWithProse(
      [
        'Verdict: approve',
        `Commit: ${SHA}`,
        '**F1** blocking open: Not fixed',
        '```json',
        '{"findings":[]}',
        '```'
      ].join('\n'),
      'msg_empty_structured_prose'
    )
    expect(scenario.read.ok).toBe(true)
    if (!scenario.read.ok) {
      return
    }
    expect(scenario.read.review.findingsRecorded).toBe(true)
    expect(scenario.read.review.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'F1', severity: 'blocking', status: 'open' })
      ])
    )
    const evaluation = evaluateGate(
      scenario.association,
      scenario.objectiveRecord,
      scenario.binding,
      scenario.read.review
    )
    expect(evaluation.ok).toBe(false)
    if (!evaluation.ok) {
      expect(evaluation.code).toBe('review_findings_open')
      expect(evaluation.message).toContain('F1')
    }
  })

  it('blocks when the structured array records only a non-blocking finding', async () => {
    const scenario = await reviewWithProse(
      [
        'Verdict: approve',
        `Commit: ${SHA}`,
        '**F1** blocking open: Not fixed',
        '```json',
        '[{"id":"F2","severity":"non_blocking","status":"open","text":"Rename the helper"}]',
        '```'
      ].join('\n'),
      'msg_non_blocking_structured_prose'
    )
    expect(scenario.read.ok).toBe(true)
    if (!scenario.read.ok) {
      return
    }
    expect(scenario.read.review.findingsRecorded).toBe(true)
    expect(scenario.read.review.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'F1', severity: 'blocking', status: 'open' })
      ])
    )
    const evaluation = evaluateGate(
      scenario.association,
      scenario.objectiveRecord,
      scenario.binding,
      scenario.read.review
    )
    expect(evaluation.ok).toBe(false)
    if (!evaluation.ok) {
      expect(evaluation.code).toBe('review_findings_open')
      expect(evaluation.message).toContain('F1')
    }
  })

  it('detects a numbered or dash blocking line even without a status word', async () => {
    const forms = [
      ['numbered', '1. Blocking: Not fixed'],
      ['dash', '- Blocking — Not fixed']
    ] as const
    for (const [label, line] of forms) {
      const scenario = await reviewWithProse(
        `Verdict: approve\nCommit: ${SHA}\n${line}`,
        `msg_bare_marker_${label}`
      )
      expect(scenario.read.ok, label).toBe(true)
      if (!scenario.read.ok) {
        continue
      }
      expect(scenario.read.review.findingsRecorded, label).toBe(false)
      expect(scenario.read.review.findings, label).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'unrecorded', severity: 'blocking', status: 'open' })
        ])
      )
      const evaluation = evaluateGate(
        scenario.association,
        scenario.objectiveRecord,
        scenario.binding,
        scenario.read.review
      )
      expect(evaluation.ok, label).toBe(false)
      if (!evaluation.ok) {
        expect(evaluation.code, label).toBe('review_findings_open')
      }
    }
  })

  it('passes when the structured array covers the prose finding as closed', async () => {
    const scenario = await reviewWithProse(
      [
        'Verdict: approved-with-findings-resolved',
        `Commit: ${SHA}`,
        '**F1** blocking closed: Fixed in abc1234',
        '```json',
        '[{"id":"F1","severity":"blocking","status":"resolved","text":"Fixed"}]',
        '```'
      ].join('\n'),
      'msg_covered_prose'
    )
    expect(scenario.read.ok).toBe(true)
    if (!scenario.read.ok) {
      return
    }
    expect(scenario.read.review.findingsRecorded).toBe(true)
    expect(scenario.read.review.findings).toEqual([
      expect.objectContaining({ id: 'F1', status: 'resolved' })
    ])
    const evaluation = evaluateGate(
      scenario.association,
      scenario.objectiveRecord,
      scenario.binding,
      scenario.read.review
    )
    expect(evaluation.ok).toBe(true)
  })
})
