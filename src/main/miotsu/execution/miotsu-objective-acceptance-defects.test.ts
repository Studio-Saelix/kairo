import { afterEach, describe, expect, it, vi } from 'vitest'
import { MiotsuObjectiveExecutor } from './miotsu-objective-executor'
import { settlePendingObjectiveAttemptRetirements } from './miotsu-objective-attempt-retirement-recovery'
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

  it('defers retirement beside an active sibling, then retires and resumes its independent issue', async () => {
    const base = objective()
    const independent: MiotsuObjectiveDocument = {
      ...base.document,
      nodes: base.document.nodes.map((node) =>
        node.issueId === 102 || node.issueId === 103 ? { ...node, dependsOn: [] } : node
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
    let openPullRequest: { number: number; url: string } | null = null
    const retireAttempt = vi.fn(async () => {
      openPullRequest = null
      return {
        ok: true as const,
        closedPullRequest: true,
        resetBranch: true,
        baseSha: MERGE_SHA
      }
    })
    const findOpenPullRequest = vi.fn(async () => ({
      ok: true as const,
      pullRequest: openPullRequest
    }))
    const executor = new MiotsuObjectiveExecutor(
      context.db,
      ports(
        {
          retireAttempt,
          findOpenPullRequest,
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

    const first = await executor.advance(association, objectiveRecord)
    expect(first.dispatched.map((task) => task.issueId).sort()).toEqual([101, 102])
    // The worker's attempt opened a pull request on the shared branch before it failed.
    openPullRequest = {
      number: 101,
      url: 'https://code.example.test/acme/miotsu/pull/101'
    }

    // The failed issue is verified while its sibling is still dispatched on the shared branch.
    completeObjectiveIssueTask(context, byIssue.get(101)!, result(101))
    const second = await executor.advance(association, objectiveRecord)
    expect(second.failedIssues).toEqual([101])
    expect(retireAttempt).not.toHaveBeenCalled()
    expect(second.dispatched).toEqual([])
    const deferred = context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 101)
    expect(deferred?.retirement).toMatchObject({
      state: 'pending',
      pullRequest: { number: 101 }
    })
    const waiting = context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 103)
    expect(waiting?.paused).toBe(true)
    expect(waiting?.lastError).toContain('stale_pull_request')

    // Once the sibling settles the same tick retires the failed attempt and starts the waiting issue.
    completeObjectiveIssueTask(context, byIssue.get(102)!, result(102))
    const third = await executor.advance(association, objectiveRecord)
    expect(retireAttempt).toHaveBeenCalledTimes(1)
    expect(retireAttempt).toHaveBeenCalledWith(
      expect.objectContaining({
        issueId: 101,
        branch: BRANCH,
        pullRequest: expect.objectContaining({ number: 101 })
      })
    )
    expect(
      context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 101)?.retirement
    ).toBeNull()
    const resumed = context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 103)
    expect(resumed?.paused).toBe(false)
    expect(resumed?.lastError).toBeNull()
    expect(third.dispatched.map((task) => task.issueId)).toContain(103)
  })

  it('does not reset under a completed sibling whose gate is pending, then merges it', async () => {
    const base = objective()
    const independent: MiotsuObjectiveDocument = {
      ...base.document,
      nodes: base.document.nodes.map((node) =>
        node.issueId === 102 || node.issueId === 103 ? { ...node, dependsOn: [] } : node
      )
    }
    const {
      context,
      association,
      objective: objectiveRecord
    } = await startedObjective({ document: independent })
    const key = bindingKey(association)
    const byIssue = new Map(
      bindings(context, association.runId).map((binding) => [binding.issueId, binding])
    )
    let openPullRequest: { number: number; url: string } | null = null
    let siblingMerged = false
    let droppedSiblingCommits = false
    const merge = vi.fn(async () => {
      siblingMerged = true
      return { ok: true as const, mergeSha: MERGE_SHA }
    })
    const retireAttempt = vi.fn(async () => {
      // A reset before the sibling's gate merges would discard its branch commits.
      if (!siblingMerged) {
        droppedSiblingCommits = true
      }
      openPullRequest = null
      return {
        ok: true as const,
        closedPullRequest: true,
        resetBranch: true,
        baseSha: MERGE_SHA
      }
    })
    const findOpenPullRequest = vi.fn(async () => ({
      ok: true as const,
      pullRequest: openPullRequest
    }))
    const executionPorts = ports(
      {
        merge,
        retireAttempt,
        findOpenPullRequest,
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
    const executor = new MiotsuObjectiveExecutor(context.db, executionPorts)

    const first = await executor.advance(association, objectiveRecord)
    expect(first.dispatched.map((task) => task.issueId).sort()).toEqual([101, 102])
    openPullRequest = {
      number: 101,
      url: 'https://code.example.test/acme/miotsu/pull/101'
    }

    // A fails while B is still dispatched, so its retirement is deferred.
    completeObjectiveIssueTask(context, byIssue.get(101)!, result(101))
    const second = await executor.advance(association, objectiveRecord)
    expect(second.failedIssues).toEqual([101])
    expect(retireAttempt).not.toHaveBeenCalled()
    expect(context.db.getMiotsuObjectiveIssueBinding(key, 101)?.retirement?.state).toBe('pending')
    const waiting = context.db.getMiotsuObjectiveIssueBinding(key, 103)
    expect(waiting?.paused).toBe(true)
    expect(waiting?.lastError).toContain('stale_pull_request')

    // B completes but its gate is still pending and has not merged: the branch is not free.
    completeObjectiveIssueTask(context, byIssue.get(102)!, result(102))
    const settlement = await settlePendingObjectiveAttemptRetirements(
      { db: context.db, ports: executionPorts },
      association,
      objectiveRecord
    )
    expect(settlement.blocked).toBe(false)
    expect(retireAttempt).not.toHaveBeenCalled()
    expect(droppedSiblingCommits).toBe(false)

    // The next tick runs B's gate first, so its merge lands before retirement resets the branch.
    const third = await executor.advance(association, objectiveRecord)
    expect(third.passedIssues).toEqual([102])
    expect(merge).toHaveBeenCalledWith(expect.objectContaining({ issueId: 102 }))
    expect(retireAttempt).toHaveBeenCalledTimes(1)
    expect(merge.mock.invocationCallOrder[0]).toBeLessThan(
      retireAttempt.mock.invocationCallOrder[0]
    )
    expect(droppedSiblingCommits).toBe(false)
    expect(context.db.getMiotsuObjectiveIssueEvidence(key, 102)?.evidence?.merge?.mergeSha).toBe(
      MERGE_SHA
    )
    expect(context.db.getMiotsuObjectiveIssueBinding(key, 101)?.retirement).toBeNull()
    const resumed = context.db.getMiotsuObjectiveIssueBinding(key, 103)
    expect(resumed?.paused).toBe(false)
    expect(third.dispatched.map((task) => task.issueId)).toContain(103)
  })

  it('defers a failure reset when a completed sibling gate is still pending', async () => {
    const base = objective()
    const independent: MiotsuObjectiveDocument = {
      ...base.document,
      nodes: base.document.nodes.map((node) =>
        node.issueId === 102 || node.issueId === 103 ? { ...node, dependsOn: [] } : node
      )
    }
    const {
      context,
      association,
      objective: objectiveRecord
    } = await startedObjective({ document: independent })
    const key = bindingKey(association)
    const byIssue = new Map(
      bindings(context, association.runId).map((binding) => [binding.issueId, binding])
    )
    let siblingMerged = false
    let droppedSiblingCommits = false
    const merge = vi.fn(async () => {
      siblingMerged = true
      return { ok: true as const, mergeSha: MERGE_SHA }
    })
    const retireAttempt = vi.fn(async () => {
      if (!siblingMerged) {
        droppedSiblingCommits = true
      }
      return {
        ok: true as const,
        closedPullRequest: true,
        resetBranch: true,
        baseSha: MERGE_SHA
      }
    })
    const executionPorts = ports(
      {
        merge,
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
    const executor = new MiotsuObjectiveExecutor(context.db, executionPorts)

    const first = await executor.advance(association, objectiveRecord)
    expect(first.dispatched.map((task) => task.issueId).sort()).toEqual([101, 102])

    // Both workers finish before the next tick; B's gate is still pending when A's gate fails.
    completeObjectiveIssueTask(context, byIssue.get(101)!, result(101))
    completeObjectiveIssueTask(context, byIssue.get(102)!, result(102))
    const second = await executor.advance(association, objectiveRecord)
    expect(second.failedIssues).toEqual([101])
    expect(second.passedIssues).toEqual([102])
    expect(retireAttempt).toHaveBeenCalledTimes(1)
    expect(merge.mock.invocationCallOrder[0]).toBeLessThan(
      retireAttempt.mock.invocationCallOrder[0]
    )
    expect(droppedSiblingCommits).toBe(false)
    expect(context.db.getMiotsuObjectiveIssueEvidence(key, 102)?.evidence?.merge?.mergeSha).toBe(
      MERGE_SHA
    )
    expect(context.db.getMiotsuObjectiveIssueBinding(key, 101)?.retirement).toBeNull()
  })

  it('blocks the next dispatch when retirement reset fails and reports the recovery', async () => {
    const {
      context,
      association,
      objective: objectiveRecord
    } = await startedObjective({
      constraints: {
        maxConcurrentWorkers: 1,
        workerClass: 'agent',
        modelClass: 'standard',
        timeoutSeconds: 3600
      }
    })
    const byIssue = new Map(
      bindings(context, association.runId).map((binding) => [binding.issueId, binding])
    )
    const retireAttempt = vi.fn(
      async (): Promise<
        | { ok: true; closedPullRequest: boolean; resetBranch: boolean; baseSha: string }
        | { ok: false; message: string }
      > => ({
        ok: false as const,
        message: 'the branch could not be reset to main'
      })
    )
    const reportStatus = vi.fn(async () => undefined)
    const executor = new MiotsuObjectiveExecutor(
      context.db,
      ports(
        {
          retireAttempt,
          reportStatus,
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

    const first = await executor.advance(association, objectiveRecord)
    expect(first.dispatched.map((task) => task.issueId)).toEqual([101])
    completeObjectiveIssueTask(context, byIssue.get(101)!, result(101))

    const blocked = await executor.advance(association, objectiveRecord)
    expect(blocked.paused).toBe(true)
    expect(blocked.outcome).toBe('blocked')
    expect(blocked.dispatched).toEqual([])
    expect(retireAttempt).toHaveBeenCalledTimes(1)
    const control = context.db.getMiotsuObjectiveExecutionControl(bindingKey(association))
    expect(control?.paused).toBe(true)
    expect(control?.pauseReason).toContain('attempt_retirement_failed')
    expect(control?.pauseReason).toContain('Recovery:')
    const failed = context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 101)
    expect(failed?.retirement).toMatchObject({
      state: 'failed',
      pullRequest: { number: 101 }
    })
    expect(failed?.retirement?.error).toContain('could not be reset')
    expect(reportStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        state: 'blocked',
        message: expect.stringContaining('attempt_retirement_failed')
      })
    )
    expect(context.db.tasks.getTask(byIssue.get(102)!.taskId)!.status).toBe('pending')

    // The marker is recoverable: resume retries the retirement before any next issue can start.
    retireAttempt.mockResolvedValueOnce({
      ok: true,
      closedPullRequest: true,
      resetBranch: true,
      baseSha: MERGE_SHA
    })
    executor.resume(association, 'resume-retirement')
    await executor.advance(association, objectiveRecord)
    expect(retireAttempt).toHaveBeenCalledTimes(2)
    expect(
      context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 101)?.retirement
    ).toBeNull()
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

    context.service.advanceRouter = (association) =>
      context.service.executor.advance(association, context.server.objective)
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
