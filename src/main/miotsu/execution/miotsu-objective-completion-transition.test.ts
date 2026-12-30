import { afterEach, describe, expect, it, vi } from 'vitest'
import { createObjectiveTestContext } from './miotsu-objective-test-fixture'
import { observedFromResult } from './miotsu-objective-observed-evidence.test-fixture'
import type { MiotsuObjectiveRuntime } from './miotsu-objective-service-context'
import type { MiotsuObjectiveRunResult } from '../../../shared/miotsu/miotsu-objective-types'

let cleanup: (() => Promise<void>) | null = null

afterEach(async () => {
  await cleanup?.()
  cleanup = null
})

const ISSUE = 42
const OBJECTIVE = 'obj-01J0EXAMPLE'
const BRANCH = 'feat/objective-endpoint'
const SHA = '8f14e45fceea167a5a36dedd4bea2543f3f3f3f3'

function result(): MiotsuObjectiveRunResult {
  return {
    issueId: ISSUE,
    identifier: 'MKT-42',
    issueKind: 'code',
    repository: 'acme/miotsu',
    branch: BRANCH,
    changedFiles: ['src/main/app.ts'],
    prRefs: [
      {
        url: 'https://code.example.test/acme/miotsu/pull/17',
        number: 17,
        headSha: SHA
      }
    ],
    implementationSha: SHA,
    criteria: [
      { criterion: 'The endpoint returns the objective document', verified: true },
      { criterion: 'Tests pass', verified: true }
    ],
    tests: [{ name: 'unit', status: 'passed' }],
    checks: [{ name: 'ci', status: 'passed', headSha: SHA, url: 'https://ci.example.test/runs/7' }],
    ciRefs: [],
    review: { outcome: 'approved', ref: 'https://code.example.test/acme/miotsu/pull/17#review' },
    limitations: [],
    completedAt: '2026-12-02T12:00:00Z',
    outcome: 'completed'
  }
}

async function completedEvidence(
  context: Awaited<ReturnType<typeof createObjectiveTestContext>>,
  runId: string
): Promise<string> {
  const association = context.db.getMiotsuObjectiveRunByRunId(runId)!
  const binding = context.db.getMiotsuObjectiveIssueBinding(
    {
      installationId: association.installationId,
      apiOrigin: association.apiOrigin,
      account: association.account,
      objectiveId: association.objectiveId,
      revision: association.revision
    },
    ISSUE
  )!
  context.db.taskStatus.updateTaskStatus(binding.taskId, 'completed', JSON.stringify(result()))
  context.db.upsertMiotsuObjectiveIssueEvidence({
    installationId: association.installationId,
    apiOrigin: association.apiOrigin,
    account: association.account,
    objectiveId: association.objectiveId,
    revision: association.revision,
    issueId: ISSUE,
    taskId: binding.taskId,
    attempt: 0,
    state: 'verified',
    evidence: observedFromResult(result(), binding.baseBranch)
  })
  context.db.setMiotsuObjectiveIssueGate(association, ISSUE, 'passed')
  context.db.tasks.setTaskCompletionGate(binding.taskId, 'passed')
  const evidence = await context.service.evidence({
    objective: OBJECTIVE,
    runId,
    issueId: ISSUE
  })
  if (!evidence.ok) {
    throw new Error(evidence.error.message)
  }
  return evidence.receipt.receiptId
}

async function startedContext(transitionIssue?: MiotsuObjectiveRuntime['transitionIssue']) {
  const context = await createObjectiveTestContext(
    transitionIssue === undefined ? {} : { transitionIssue }
  )
  cleanup = context.cleanup
  const claimed = await context.service.claim({ objective: OBJECTIVE, branch: BRANCH })
  if (!claimed.ok) {
    throw new Error(claimed.error.message)
  }
  const started = await context.service.start({
    objective: OBJECTIVE,
    runId: claimed.association.runId
  })
  if (!started.ok) {
    throw new Error(started.error.message)
  }
  return { context, association: claimed.association }
}

describe('objective completion issue transition', () => {
  it('records the transition and the resulting state after Miotsu accepts completion', async () => {
    const transitionIssue = vi.fn(async ({ issueId }: { issueId: number }) => ({
      ok: true as const,
      transition: {
        issueId,
        identifier: 'MKT-42',
        fromStateId: '2',
        toStateId: '4',
        stateId: '4',
        stateName: 'Done',
        transitionedAt: '2026-12-02T21:30:00Z'
      }
    }))
    const { context, association } = await startedContext(transitionIssue)
    const receiptId = await completedEvidence(context, association.runId)
    const completed = await context.service.complete({
      objective: OBJECTIVE,
      runId: association.runId,
      receiptIds: [receiptId]
    })
    expect(completed.ok).toBe(true)
    expect(transitionIssue).toHaveBeenCalledWith(
      expect.objectContaining({ issueId: ISSUE, principalId: 'user-7' })
    )
    const key = {
      installationId: association.installationId,
      apiOrigin: association.apiOrigin,
      account: association.account,
      objectiveId: association.objectiveId,
      revision: association.revision
    }
    const transition = {
      issueId: ISSUE,
      identifier: 'MKT-42',
      fromStateId: '2',
      toStateId: '4',
      stateId: '4',
      stateName: 'Done',
      transitionedAt: '2026-12-02T21:30:00Z'
    }
    expect(context.db.getMiotsuObjectiveExecutionControl(key)?.issueTransitions).toEqual([
      transition
    ])
    expect(context.db.getMiotsuObjectiveIssueBinding(key, ISSUE)?.transition).toEqual(transition)
  })

  it('reconciles a missed transition without moving an issue its gate already transitioned', async () => {
    const transitionIssue = vi.fn(async () => ({
      ok: true as const,
      transition: {
        issueId: ISSUE,
        toStateId: '4',
        stateId: '4',
        stateName: 'Done',
        transitionedAt: '2026-12-02T21:30:00Z'
      }
    }))
    const { context, association } = await startedContext(transitionIssue)
    const receiptId = await completedEvidence(context, association.runId)
    const key = {
      installationId: association.installationId,
      apiOrigin: association.apiOrigin,
      account: association.account,
      objectiveId: association.objectiveId,
      revision: association.revision
    }
    const gateTransition = {
      issueId: ISSUE,
      identifier: 'MKT-42',
      fromStateId: '2',
      toStateId: '4',
      stateId: '4',
      stateName: 'Done',
      transitionedAt: '2026-12-02T21:00:00Z'
    }
    context.db.setMiotsuObjectiveIssueTransition(key, ISSUE, gateTransition)

    const completed = await context.service.complete({
      objective: OBJECTIVE,
      runId: association.runId,
      receiptIds: [receiptId]
    })
    expect(completed.ok).toBe(true)
    expect(transitionIssue).not.toHaveBeenCalled()
    expect(context.db.getMiotsuObjectiveIssueBinding(key, ISSUE)?.transition).toEqual(
      gateTransition
    )
    expect(context.db.getMiotsuObjectiveExecutionControl(key)?.issueTransitions).toEqual([
      gateTransition
    ])
  })

  it('refuses a token without the Planning transition scope before any claim', async () => {
    const context = await createObjectiveTestContext({
      scopes: [
        'objectives:read',
        'objectives:claim',
        'objectives:status',
        'objectives:cancel',
        'evidence:write'
      ]
    })
    cleanup = context.cleanup
    const claimed = await context.service.claim({ objective: OBJECTIVE, branch: BRANCH })
    expect(claimed.ok).toBe(false)
    if (claimed.ok) {
      return
    }
    expect(claimed.error.detail).toBe('planning_scope_missing')
    expect(claimed.error.message).toContain('issue:transition')
    expect(context.server.requestCount('/claims')).toBe(0)
  })

  it('retries a refused transition and reports the objective incomplete until it succeeds', async () => {
    let calls = 0
    const transitionIssue = vi.fn(async ({ issueId }: { issueId: number }) => {
      calls += 1
      if (calls <= 2) {
        return { ok: false as const, message: 'insufficient_scope: issue:transition' }
      }
      return {
        ok: true as const,
        transition: {
          issueId,
          identifier: 'MKT-42',
          fromStateId: '2',
          toStateId: '4',
          stateId: '4',
          stateName: 'Done',
          transitionedAt: '2026-12-02T21:30:00Z'
        }
      }
    })
    const { context, association } = await startedContext(transitionIssue)
    const receiptId = await completedEvidence(context, association.runId)
    const key = {
      installationId: association.installationId,
      apiOrigin: association.apiOrigin,
      account: association.account,
      objectiveId: association.objectiveId,
      revision: association.revision
    }
    const first = await context.service.complete({
      objective: OBJECTIVE,
      runId: association.runId,
      receiptIds: [receiptId]
    })
    expect(first.ok).toBe(false)
    expect(context.db.getMiotsuObjectiveExecutionControl(key)?.outcome).toBe('blocked')
    expect(context.db.getMiotsuObjectiveExecutionControl(key)?.outcomeReason).toContain(
      'completion_incomplete'
    )
    expect(context.db.getMiotsuObjectiveExecutionControl(key)?.issueTransitions).toEqual([])

    // Miotsu reports the objective completed; the next read must finish the outstanding transition.
    const retried = await context.service.status({
      objective: OBJECTIVE,
      runId: association.runId,
      state: 'executing'
    })
    expect(retried.ok).toBe(true)
    const control = context.db.getMiotsuObjectiveExecutionControl(key)
    expect(control?.outcome).toBe('completed')
    expect(control?.issueTransitions).toEqual([
      {
        issueId: ISSUE,
        identifier: 'MKT-42',
        fromStateId: '2',
        toStateId: '4',
        stateId: '4',
        stateName: 'Done',
        transitionedAt: '2026-12-02T21:30:00Z'
      }
    ])
    expect(transitionIssue).toHaveBeenCalledTimes(3)
  })

  it('reports an incomplete completion when the transition is refused', async () => {
    const { context, association } = await startedContext(async () => ({
      ok: false as const,
      message: 'permission denied'
    }))
    const receiptId = await completedEvidence(context, association.runId)
    const completed = await context.service.complete({
      objective: OBJECTIVE,
      runId: association.runId,
      receiptIds: [receiptId]
    })
    expect(completed.ok).toBe(false)
    const control = context.db.getMiotsuObjectiveExecutionControl({
      installationId: association.installationId,
      apiOrigin: association.apiOrigin,
      account: association.account,
      objectiveId: association.objectiveId,
      revision: association.revision
    })
    expect(control?.outcome).toBe('blocked')
    expect(control?.outcomeReason).toContain('completion_incomplete')
  })
})
