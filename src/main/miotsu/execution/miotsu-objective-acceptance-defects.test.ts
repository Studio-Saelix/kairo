import { afterEach, describe, expect, it, vi } from 'vitest'
import { MiotsuObjectiveExecutor } from './miotsu-objective-executor'
import { createObjectiveTestContext, objectiveFixture } from './miotsu-objective-test-fixture'
import {
  BRANCH,
  MERGE_SHA,
  OBJECTIVE_ID,
  SHA,
  bindingKey,
  bindings,
  completeObjectiveIssueTask,
  objective,
  observed,
  ports,
  result
} from './miotsu-objective-executor-test-data'
import type {
  MiotsuObjectiveDocument,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation
} from '../../../shared/miotsu/miotsu-objective-types'

let cleanup: (() => Promise<void>) | null = null

afterEach(async () => {
  await cleanup?.()
  cleanup = null
})

async function startedObjective(
  overrides: Partial<MiotsuObjectiveRecord> = {},
  issues = [101, 102, 103, 104]
): Promise<{
  context: Awaited<ReturnType<typeof createObjectiveTestContext>>
  association: MiotsuObjectiveRunAssociation
  objective: MiotsuObjectiveRecord
}> {
  const context = await createObjectiveTestContext({ objective: objective(overrides, issues) })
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
  return { context, association: started.association, objective: started.objective }
}

function failedAttemptPort() {
  return vi.fn(async () => ({
    ok: true as const,
    closedPullRequest: true,
    resetBranch: true,
    baseSha: MERGE_SHA
  }))
}

describe('objective acceptance defects', () => {
  it('retires a failed attempt so an independent issue starts with its own pull request', async () => {
    const base = objective()
    const independent: MiotsuObjectiveDocument = {
      ...base.document,
      nodes: base.document.nodes.map((node) =>
        node.issueId === 103 ? { ...node, dependsOn: [] } : node
      )
    }
    const {
      context,
      association,
      objective: objectiveRecord
    } = await startedObjective({ document: independent })
    const byIssue = new Map(
      bindings(context, association.runId).map((binding) => [binding.issueId, binding])
    )
    completeObjectiveIssueTask(context, byIssue.get(101)!, result(101))
    const retireAttempt = failedAttemptPort()
    const executor = new MiotsuObjectiveExecutor(
      context.db,
      ports(
        {
          retireAttempt,
          probe: async ({ binding }) => ({
            issuePresent: true,
            issueIdentifier: `MKT-${binding.issueId}`,
            repositoryState: 'clean',
            headSha: SHA,
            evidence: observed(
              binding.issueId,
              binding.issueId === 101
                ? {
                    tests: [{ command: 'unit', status: 'failed', exitCode: 1, headSha: SHA }]
                  }
                : {}
            )
          })
        },
        context.db
      )
    )

    const advanced = await executor.advance(association, objectiveRecord)
    expect(advanced.failedIssues).toEqual([101])
    expect(advanced.dispatched.map((task) => task.issueId)).toContain(103)
    expect(retireAttempt).toHaveBeenCalledTimes(1)
    expect(retireAttempt).toHaveBeenCalledWith(
      expect.objectContaining({
        issueId: 101,
        branch: BRANCH,
        pullRequest: expect.objectContaining({ number: 101 })
      })
    )
    const failed = context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 101)
    expect(failed?.lastError).toContain('retired_attempt')
    expect(failed?.lastError).toContain('closed its pull request')

    // The independent issue finishes with its own attempt's pull request, not the failed one.
    completeObjectiveIssueTask(context, byIssue.get(103)!, result(103))
    const second = await executor.advance(association, objectiveRecord)
    expect(second.passedIssues).toEqual([103])
    expect(retireAttempt).toHaveBeenCalledTimes(1)
    expect(
      context.db.getMiotsuObjectiveIssueEvidence(bindingKey(association), 103)?.evidence
        ?.implementation?.prRefs[0]?.number
    ).toBe(103)
  })

  it('pauses with merge_not_authorized, never merges, and never retires the approved branch', async () => {
    const merge = vi.fn(async () => ({ ok: true as const, mergeSha: MERGE_SHA }))
    const retireAttempt = failedAttemptPort()
    const reportStatus = vi.fn(async () => undefined)
    const {
      context,
      association,
      objective: objectiveRecord
    } = await startedObjective({
      merge: {
        authorized: false,
        method: 'squash',
        requiredChecks: [],
        requireReview: true
      }
    })
    const byIssue = new Map(
      bindings(context, association.runId).map((binding) => [binding.issueId, binding])
    )
    completeObjectiveIssueTask(
      context,
      byIssue.get(101)!,
      result(101, {
        mergeDisposition: 'not_authorized',
        mergeReason: 'The objective does not authorize a merge.'
      })
    )
    const executor = new MiotsuObjectiveExecutor(
      context.db,
      ports({ merge, reportStatus, retireAttempt })
    )
    const advanced = await executor.advance(association, objectiveRecord)
    expect(advanced.passedIssues).toEqual([])
    expect(advanced.pausedIssues).toEqual([101])
    expect(advanced.paused).toBe(false)
    expect(merge).not.toHaveBeenCalled()
    expect(retireAttempt).not.toHaveBeenCalled()
    expect(reportStatus).toHaveBeenCalledWith(expect.objectContaining({ state: 'blocked' }))
    expect(context.db.getMiotsuObjectiveExecutionControl(bindingKey(association))?.paused).toBe(
      false
    )
    const paused = context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 101)
    expect(paused?.paused).toBe(true)
    expect(paused?.lastError).toContain('merge_not_authorized')
  })

  it('resumes a stale claim by its holder and then evaluates the merge authorization gate', async () => {
    const merge = vi.fn(async () => ({ ok: true as const, mergeSha: MERGE_SHA }))
    const retireAttempt = failedAttemptPort()
    const reportStatus = vi.fn(async () => undefined)
    const context = await createObjectiveTestContext({
      objective: objectiveFixture({
        merge: { authorized: false, method: 'squash', requiredChecks: [], requireReview: true }
      }),
      execution: {
        probe: async ({ binding }) => ({
          issuePresent: true,
          issueIdentifier: `MKT-${binding.issueId}`,
          repositoryState: 'clean',
          headSha: SHA,
          evidence: observed(binding.issueId, {
            criteria: [
              { criterion: 'The endpoint returns the objective document', verified: true },
              { criterion: 'Tests pass', verified: true }
            ]
          })
        }),
        merge,
        retireAttempt,
        reportStatus
      }
    })
    cleanup = context.cleanup
    const claimed = await context.service.claim({
      objective: 'obj-01J0EXAMPLE',
      branch: BRANCH
    })
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      return
    }
    const started = await context.service.start({
      objective: 'obj-01J0EXAMPLE',
      runId: claimed.association.runId
    })
    expect(started.ok).toBe(true)
    if (!started.ok) {
      return
    }
    const key = {
      installationId: started.association.installationId,
      apiOrigin: started.association.apiOrigin,
      account: started.association.account,
      objectiveId: started.association.objectiveId,
      revision: started.association.revision
    }
    const binding = context.db.listMiotsuObjectiveIssueBindings(key)[0]
    completeObjectiveIssueTask(context, binding, result(binding.issueId))
    context.server.objective = {
      ...context.server.objective,
      status: 'stale',
      claims: context.server.objective.claims.map((claim) => ({
        ...claim,
        state: 'stale' as const,
        active: false
      }))
    }

    await context.service.renewActiveStatuses()

    // The holder resumed the same execution reference, then the gate paused for merge authorization.
    const resumed = context.server.requests.findLast(
      (request) => request.method === 'POST' && request.url.endsWith('/start')
    )
    expect(resumed?.body).toMatchObject({
      revision: started.association.revision,
      executionRef: started.association.executionRef
    })
    expect(
      context.server.objective.claims.find((claim) => claim.claimId === started.association.claimId)
        ?.state
    ).toBe('started')
    const paused = context.db.getMiotsuObjectiveIssueBinding(key, binding.issueId)
    expect(paused?.paused).toBe(true)
    expect(paused?.lastError).toContain('merge_not_authorized')
    expect(merge).not.toHaveBeenCalled()
    expect(retireAttempt).not.toHaveBeenCalled()
    expect(reportStatus).toHaveBeenCalledWith(expect.objectContaining({ state: 'blocked' }))
  })
})
