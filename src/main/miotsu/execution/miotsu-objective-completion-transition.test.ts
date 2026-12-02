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
  context.db.updateTaskStatus(binding.taskId, 'completed', JSON.stringify(result()))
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
  context.db.setTaskCompletionGate(binding.taskId, 'passed')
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
    expect(
      context.db.getMiotsuObjectiveExecutionControl({
        installationId: association.installationId,
        apiOrigin: association.apiOrigin,
        account: association.account,
        objectiveId: association.objectiveId,
        revision: association.revision
      })?.issueTransitions
    ).toEqual([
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
