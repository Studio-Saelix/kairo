import { afterEach, describe, expect, it } from 'vitest'
import type { MiotsuObjectiveRunResult } from '../../../shared/miotsu/miotsu-objective-types'
import { createObjectiveTestContext } from './miotsu-objective-test-fixture'
import { observedFromResult } from './miotsu-objective-observed-evidence.test-fixture'
import {
  BRANCH,
  bindings,
  objective as objectiveRecord,
  ports
} from './miotsu-objective-executor-test-data'

let cleanup: (() => Promise<void>) | null = null

afterEach(async () => {
  await cleanup?.()
  cleanup = null
})

function result(): MiotsuObjectiveRunResult {
  return {
    issueId: 42,
    identifier: 'MKT-42',
    issueKind: 'code',
    repository: 'acme/miotsu',
    branch: 'feat/objective-endpoint',
    changedFiles: ['src/main/app.ts'],
    prRefs: [
      {
        url: 'https://code.example.test/acme/miotsu/pull/17',
        number: 17,
        headSha: '8f14e45fceea167a5a36dedd4bea2543f3f3f3f3'
      }
    ],
    implementationSha: '8f14e45fceea167a5a36dedd4bea2543f3f3f3f3',
    mergeDisposition: 'not_authorized',
    mergeReason: 'The objective does not authorize a merge.',
    criteria: [
      { criterion: 'The endpoint returns the objective document', verified: true },
      { criterion: 'Tests pass', verified: true }
    ],
    tests: [{ name: 'unit', status: 'passed' }],
    checks: [],
    ciRefs: [],
    review: {
      outcome: 'approved',
      ref: 'https://code.example.test/acme/miotsu/pull/17#review'
    },
    limitations: [],
    completedAt: '2026-12-02T12:00:00Z',
    outcome: 'completed'
  }
}

function seedTaskEvidence(
  context: Awaited<ReturnType<typeof createObjectiveTestContext>>,
  runId: string,
  _result: MiotsuObjectiveRunResult
): void {
  const association = context.db.getMiotsuObjectiveRunByRunId(runId)!
  const binding = context.db.getMiotsuObjectiveIssueBinding(association, 42)!
  context.db.updateTaskStatus(binding.taskId, 'completed', JSON.stringify(result()))
  context.db.upsertMiotsuObjectiveIssueEvidence({
    ...association,
    issueId: 42,
    taskId: binding.taskId,
    attempt: binding.attempts,
    state: 'verified',
    evidence: observedFromResult(result(), binding.baseBranch)
  })
  context.db.setMiotsuObjectiveIssueGate(association, 42, 'passed')
  context.db.setTaskCompletionGate(binding.taskId, 'passed')
}

function completePosts(context: Awaited<ReturnType<typeof createObjectiveTestContext>>) {
  return context.server.requests.filter(
    (request) => request.method === 'POST' && request.url.endsWith('/complete')
  )
}

describe('Miotsu objective completion authority', () => {
  it('refuses evidence and completion for an issue paused at the merge gate', async () => {
    const pausedObjective = objectiveRecord({
      merge: { authorized: false, method: 'squash', requiredChecks: [], requireReview: true }
    })
    const context = await createObjectiveTestContext({
      objective: pausedObjective,
      execution: ports()
    })
    cleanup = context.cleanup
    const claimed = await context.service.claim({
      objective: pausedObjective.objectiveId,
      branch: BRANCH
    })
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      return
    }
    expect(
      (
        await context.service.start({
          objective: pausedObjective.objectiveId,
          runId: claimed.association.runId
        })
      ).ok
    ).toBe(true)
    const binding = bindings(context, claimed.association.runId).find(
      (entry) => entry.issueId === 101
    )!
    context.db.updateTaskStatus(binding.taskId, 'completed', JSON.stringify(result()))
    const advanced = await context.service.executor.advance(
      context.db.getMiotsuObjectiveRunByRunId(claimed.association.runId)!,
      context.server.objective
    )
    expect(advanced.pausedIssues).toEqual([101])
    const evidencePosts = () =>
      context.server.requests.filter(
        (request) => request.method === 'POST' && request.url.includes('/evidence')
      )
    expect(evidencePosts()).toHaveLength(0)

    const reported = await context.service.evidence({
      objective: pausedObjective.objectiveId,
      runId: claimed.association.runId,
      issueId: 101,
      taskId: binding.taskId
    })
    expect(reported.ok).toBe(false)
    if (!reported.ok) {
      expect(reported.error.detail).toBe('issue_paused')
    }
    expect(evidencePosts()).toHaveLength(0)

    const completed = await context.service.complete({
      objective: pausedObjective.objectiveId,
      runId: claimed.association.runId
    })
    expect(completed.ok).toBe(false)
    if (!completed.ok) {
      expect(completed.error.detail).toBe('issue_paused')
    }
    expect(completePosts(context)).toHaveLength(0)
  })

  it('refuses completion for a paused issue that still has verified evidence', async () => {
    const context = await createObjectiveTestContext()
    cleanup = context.cleanup
    const claimed = await context.service.claim({
      objective: 'obj-01J0EXAMPLE',
      branch: 'feat/objective-endpoint'
    })
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      return
    }
    expect(
      (
        await context.service.start({
          objective: 'obj-01J0EXAMPLE',
          runId: claimed.association.runId
        })
      ).ok
    ).toBe(true)
    seedTaskEvidence(context, claimed.association.runId, result())
    context.service.pauseExecution({
      objective: 'obj-01J0EXAMPLE',
      runId: claimed.association.runId,
      reason: 'merge is not authorized',
      actionKey: 'pause-before-complete'
    })
    const completed = await context.service.complete({
      objective: 'obj-01J0EXAMPLE',
      runId: claimed.association.runId
    })
    expect(completed.ok).toBe(false)
    if (completed.ok) {
      return
    }
    expect(completed.error.detail).toBe('execution_paused')
    expect(completePosts(context)).toHaveLength(0)
  })

  it('refuses completion for an issue paused as an unauthorized merge', async () => {
    const context = await createObjectiveTestContext()
    cleanup = context.cleanup
    const claimed = await context.service.claim({
      objective: 'obj-01J0EXAMPLE',
      branch: 'feat/objective-endpoint'
    })
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      return
    }
    expect(
      (
        await context.service.start({
          objective: 'obj-01J0EXAMPLE',
          runId: claimed.association.runId
        })
      ).ok
    ).toBe(true)
    seedTaskEvidence(context, claimed.association.runId, result())
    const association = context.db.getMiotsuObjectiveRunByRunId(claimed.association.runId)!
    context.db.setMiotsuObjectiveIssuePaused(association, 42, true, 'merge not authorized')
    const completed = await context.service.complete({
      objective: 'obj-01J0EXAMPLE',
      runId: claimed.association.runId
    })
    expect(completed.ok).toBe(false)
    if (completed.ok) {
      return
    }
    expect(completed.error.detail).toBe('issue_paused')
    expect(completePosts(context)).toHaveLength(0)
  })

  it('refuses completion while the issue gate is still pending', async () => {
    const context = await createObjectiveTestContext()
    cleanup = context.cleanup
    const claimed = await context.service.claim({
      objective: 'obj-01J0EXAMPLE',
      branch: 'feat/objective-endpoint'
    })
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      return
    }
    expect(
      (
        await context.service.start({
          objective: 'obj-01J0EXAMPLE',
          runId: claimed.association.runId
        })
      ).ok
    ).toBe(true)
    seedTaskEvidence(context, claimed.association.runId, result())
    const association = context.db.getMiotsuObjectiveRunByRunId(claimed.association.runId)!
    const key = {
      installationId: association.installationId,
      apiOrigin: association.apiOrigin,
      account: association.account,
      objectiveId: association.objectiveId,
      revision: association.revision
    }
    context.db.setMiotsuObjectiveIssueGate(key, 42, 'pending')
    const completed = await context.service.complete({
      objective: 'obj-01J0EXAMPLE',
      runId: claimed.association.runId
    })
    expect(completed.ok).toBe(false)
    if (completed.ok) {
      return
    }
    expect(completed.error.detail).toBe('gate_pending')
    expect(completePosts(context)).toHaveLength(0)
  })
})
