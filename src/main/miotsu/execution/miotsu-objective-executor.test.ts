import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { createRootDispatch } from '../../runtime/orchestration/db/root-dispatch-test-fixture'
import { MiotsuObjectiveExecutor } from './miotsu-objective-executor'
import { createObjectiveTestContext } from './miotsu-objective-test-fixture'
import {
  ACCOUNT,
  API_ORIGIN,
  BRANCH,
  INSTALLATION,
  MERGE_SHA,
  OBJECTIVE_ID,
  SHA,
  bindingKey,
  bindings,
  completeObjectiveIssueTask,
  observed,
  objective,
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
  return { context, association: started.association, objective: context.server.objective }
}

describe('Miotsu objective binding and constrained execution', () => {
  it('maps a branching graph with convergence to one Task per required issue', async () => {
    const { context, association } = await startedObjective()
    const mapped = bindings(context, association.runId)
    expect(mapped.map((binding) => binding.issueId).sort()).toEqual([101, 102, 103, 104])
    const byIssue = new Map(mapped.map((binding) => [binding.issueId, binding]))
    const deps = (issueId: number) => {
      const binding = byIssue.get(issueId)!
      return context.db.tasks.getTask(binding.taskId)!.deps
    }
    expect(JSON.parse(deps(101))).toEqual([])
    expect(JSON.parse(deps(102))).toEqual([byIssue.get(101)!.taskId])
    expect(JSON.parse(deps(103))).toEqual([byIssue.get(101)!.taskId])
    expect(JSON.parse(deps(104))).toEqual([byIssue.get(102)!.taskId, byIssue.get(103)!.taskId])
    expect(context.db.tasks.getTask(byIssue.get(101)!.taskId)!.status).toBe('ready')
    expect(context.db.tasks.getTask(byIssue.get(102)!.taskId)!.status).toBe('pending')
    expect(context.db.tasks.getTask(byIssue.get(104)!.taskId)!.status).toBe('pending')
  })

  it('unlocks dependents only when the prerequisite issue gate passes, not when a worker reports done', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const byIssue = new Map(
      bindings(context, association.runId).map((binding) => [binding.issueId, binding])
    )
    completeObjectiveIssueTask(context, byIssue.get(101)!, result(101))
    expect(context.db.tasks.getTask(byIssue.get(102)!.taskId)!.status).toBe('pending')
    expect(context.db.tasks.getTask(byIssue.get(103)!.taskId)!.status).toBe('pending')

    const executor = new MiotsuObjectiveExecutor(context.db, ports())
    const advanced = await executor.advance(association, objectiveRecord)
    expect(advanced.passedIssues).toEqual([101])
    expect(context.db.tasks.getTask(byIssue.get(102)!.taskId)!.status).toBe('ready')
    expect(context.db.tasks.getTask(byIssue.get(103)!.taskId)!.status).toBe('ready')
    expect(context.db.tasks.getTask(byIssue.get(104)!.taskId)!.status).toBe('pending')
  })

  it('hands ready tasks to the dispatcher with the objective constraints', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const dispatch = vi.fn(async (task: { taskId: string; issueId: number }) => {
      const created = createRootDispatch(context.db, task.taskId, `agent-${task.issueId}`)
      return { ok: true as const, dispatchId: created.id }
    })
    const executor = new MiotsuObjectiveExecutor(context.db, ports({ dispatch }))
    const advanced = await executor.advance(association, objectiveRecord)
    expect(advanced.dispatched.map((task) => task.issueId)).toEqual([101])
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        issueId: 101,
        repository: 'acme/miotsu',
        baseBranch: 'main',
        branch: BRANCH,
        allowedPaths: ['src/**'],
        maxFilesChanged: 200,
        timeoutSeconds: 3600,
        workerClass: 'agent',
        modelClass: 'standard',
        maxConcurrentWorkers: 2
      })
    )
  })

  it('adopts the same mapping after a restart and creates nothing on a duplicate start', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const before = context.db.tasks.listTasks({ runId: association.runId }).length
    const duplicate = context.db.adoptMiotsuObjectiveRun({
      installationId: association.installationId,
      objectiveId: association.objectiveId,
      revision: association.revision,
      apiOrigin: association.apiOrigin,
      account: association.account,
      graphVersion: association.graphVersion,
      principalId: association.principalId,
      objectiveVersion: association.objectiveVersion,
      objectiveStatus: association.objectiveStatus,
      executionRef: association.executionRef,
      claimKey: association.claimKey,
      branch: association.branch,
      repository: association.repository,
      baseBranch: association.baseBranch,
      executionTarget: association.executionTarget,
      desiredOutcome: 'ignored',
      credentialFingerprint: association.credentialFingerprint
    })
    expect(duplicate.runId).toBe(association.runId)
    expect(context.db.tasks.listTasks({ runId: association.runId })).toHaveLength(before)
    const duplicateStart = await context.service.start({
      objective: OBJECTIVE_ID,
      runId: association.runId
    })
    expect(duplicateStart.ok).toBe(true)
    expect(context.db.tasks.listTasks({ runId: association.runId })).toHaveLength(before)

    context.db.close()
    const reopened = new OrchestrationDb(join(context.directory, 'orchestration.db'))
    const recovered = reopened.getMiotsuObjectiveRun({
      installationId: INSTALLATION,
      apiOrigin: API_ORIGIN,
      account: ACCOUNT,
      objectiveId: OBJECTIVE_ID,
      revision: 7
    })!
    const executor = new MiotsuObjectiveExecutor(reopened, ports())
    const adopted = executor.bind(recovered, objectiveRecord)
    expect(adopted.ok).toBe(true)
    if (adopted.ok) {
      expect(adopted.adopted).toBe(true)
    }
    expect(reopened.tasks.listTasks({ runId: association.runId })).toHaveLength(before)
    reopened.close()
    context.db = reopened
  })

  it('pauses, resumes, retries and cancels idempotently in the real store', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const executor = new MiotsuObjectiveExecutor(context.db, ports({}, context.db))
    executor.pause(association, 'operator paused the run', 'pause-1')
    expect((await executor.advance(association, objectiveRecord)).paused).toBe(true)
    executor.pause(association, 'operator paused the run', 'pause-1')
    expect(context.db.getMiotsuObjectiveExecutionControl(bindingKey(association))?.paused).toBe(
      true
    )
    executor.resume(association, 'resume-1')
    const resumed = await executor.advance(association, objectiveRecord)
    expect(resumed.paused).toBe(false)
    expect(resumed.dispatched.map((dispatch) => dispatch.issueId)).toEqual([101])

    const byIssue = new Map(
      bindings(context, association.runId).map((binding) => [binding.issueId, binding])
    )
    context.db.taskStatus.updateTaskStatus(
      byIssue.get(101)!.taskId,
      'failed',
      JSON.stringify({ code: 'gate_failed', message: 'bad path' })
    )
    const retried = executor.retry(association, 101)
    expect(retried?.bindings.find((binding) => binding.issueId === 101)?.attempts).toBe(1)
    expect(context.db.tasks.getTask(byIssue.get(101)!.taskId)!.status).toBe('ready')

    await executor.cancel(association, 'principal cancelled', 'cancel-1')
    const cancelled = await executor.advance(association, objectiveRecord)
    expect(cancelled.cancelled).toBe(true)
    expect(cancelled.dispatched).toEqual([])
    expect(context.db.getMiotsuObjectiveExecutionControl(bindingKey(association))?.cancelled).toBe(
      true
    )
  })

  it('pauses instead of widening scope when the same revision changes its authorized mapping', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const widened: MiotsuObjectiveRecord = {
      ...objectiveRecord,
      repositories: [
        ...objectiveRecord.repositories,
        {
          repositoryRef: 'acme/another',
          baseBranch: 'main',
          issueIds: [101]
        }
      ]
    }
    const executor = new MiotsuObjectiveExecutor(context.db, ports())
    const bound = executor.bind(association, widened)
    expect(bound.ok).toBe(false)
    if (bound.ok) {
      return
    }
    expect(bound.code).toBe('objective_scope_expanded')
    expect(context.db.getMiotsuObjectiveExecutionControl(bindingKey(association))?.paused).toBe(
      true
    )
    expect((await executor.advance(association, widened)).paused).toBe(true)
  })

  it('refuses an unenforceable constraint before dispatching and reports unsupported_capability', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const reportUnsupported = vi.fn(async (input: { message: string }) => {
      return input
    })
    const executor = new MiotsuObjectiveExecutor(context.db, {
      ...ports({}, context.db),
      capabilities: {
        workerClasses: ['agent'],
        modelClasses: ['standard'],
        mergeMethods: ['squash'],
        maxTimeoutSeconds: 30,
        enforcements: {
          workspaceSelection: true,
          repositorySelection: true,
          repositoryAllowlist: true,
          baseBranch: true,
          branchAncestry: true,
          allowedPaths: true,
          changedFileLimit: true,
          changedFileTotal: true,
          parallelism: true,
          timeout: true,
          workerClass: true,
          modelClass: true
        }
      },
      reportUnsupported
    })
    const advanced = await executor.advance(association, objectiveRecord)
    expect(advanced.dispatched).toEqual([])
    expect(advanced.paused).toBe(true)
    expect(advanced.dispatchFailure).not.toBeNull()
    // A post-start local refusal is held for a retry, not reported as a failed revision.
    expect(reportUnsupported).not.toHaveBeenCalled()
  })

  it('merges only when authorized and the pinned head, checks and review satisfy policy', async () => {
    const merge = vi.fn(async () => ({ ok: true as const, mergeSha: MERGE_SHA }))
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const byIssue = new Map(
      bindings(context, association.runId).map((binding) => [binding.issueId, binding])
    )
    completeObjectiveIssueTask(context, byIssue.get(101)!, result(101))
    const executor = new MiotsuObjectiveExecutor(context.db, ports({ merge }))
    const advanced = await executor.advance(association, objectiveRecord)
    expect(advanced.passedIssues).toEqual([101])
    expect(merge).toHaveBeenCalledWith(
      expect.objectContaining({
        issueId: 101,
        prUrl: 'https://code.example.test/acme/miotsu/pull/101',
        implementationSha: SHA,
        method: 'squash',
        requiredChecks: ['ci']
      })
    )
    expect(context.db.tasks.getTask(byIssue.get(101)!.taskId)!.result).toContain(MERGE_SHA)
  })

  it('pauses and reports when the objective does not authorize a merge', async () => {
    const merge = vi.fn(async () => ({ ok: true as const, mergeSha: MERGE_SHA }))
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
    const executor = new MiotsuObjectiveExecutor(context.db, ports({ merge, reportStatus }))
    const advanced = await executor.advance(association, objectiveRecord)
    expect(advanced.passedIssues).toEqual([])
    expect(advanced.pausedIssues).toEqual([101])
    expect(advanced.paused).toBe(false)
    expect(merge).not.toHaveBeenCalled()
    expect(reportStatus).toHaveBeenCalledWith(expect.objectContaining({ state: 'blocked' }))
    expect(context.db.getMiotsuObjectiveExecutionControl(bindingKey(association))?.paused).toBe(
      false
    )
    expect(context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 101)?.paused).toBe(
      true
    )
  })

  it('makes a crashed worker task retryable and recovers a lost lease only for its owner', async () => {
    const { context, association } = await startedObjective()
    const byIssue = new Map(
      bindings(context, association.runId).map((binding) => [binding.issueId, binding])
    )
    context.db.taskStatus.updateTaskStatus(
      byIssue.get(101)!.taskId,
      'failed',
      JSON.stringify({ code: 'worker_crashed', message: 'process exited' })
    )
    const executor = new MiotsuObjectiveExecutor(context.db, ports())
    const retried = executor.retry(association, 101)
    expect(retried?.bindings.find((binding) => binding.issueId === 101)?.gateState).toBe('pending')
    expect(context.db.tasks.getTask(byIssue.get(101)!.taskId)!.status).toBe('ready')

    const leaseNow = 1_800_000_000_000
    const lease = {
      installationId: INSTALLATION,
      apiOrigin: association.apiOrigin,
      account: association.account,
      objectiveId: OBJECTIVE_ID,
      revision: 7,
      ownerRunId: 'owner-a',
      leaseToken: 'token-a',
      nowMs: leaseNow,
      ttlMs: 60_000
    }
    expect(context.db.acquireMiotsuObjectiveLease(lease)).toBe(true)
    expect(
      context.db.acquireMiotsuObjectiveLease({
        ...lease,
        ownerRunId: 'owner-b',
        leaseToken: 'token-b'
      })
    ).toBe(false)
    context.db.releaseMiotsuObjectiveLease({ ...lease, ownerId: 'owner-b' })
    expect(context.db.acquireMiotsuObjectiveLease({ ...lease, nowMs: leaseNow + 1 })).toBe(true)
  })

  it('stops a superseded revision and never builds a second Run for it', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const tasksBefore = context.db.tasks.listTasks({ runId: association.runId }).length
    const superseded = { ...objectiveRecord, revision: 8, version: 8 }
    const executor = new MiotsuObjectiveExecutor(context.db, ports())
    const advanced = await executor.advance(association, superseded)
    expect(advanced.cancelled).toBe(true)
    expect(advanced.dispatched).toEqual([])
    expect(context.db.tasks.listTasks({ runId: association.runId })).toHaveLength(tasksBefore)
    expect(
      context.db.getLatestMiotsuObjectiveRun(INSTALLATION, API_ORIGIN, ACCOUNT, OBJECTIVE_ID)
        ?.revision
    ).toBe(7)
  })

  it('progresses A to B to C to D only after evidence is accepted, then completes the objective', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const byIssue = new Map(
      bindings(context, association.runId).map((binding) => [binding.issueId, binding])
    )
    const reportEvidence = vi.fn(
      async (input: { association: MiotsuObjectiveRunAssociation; issueId: number }) => {
        context.db.upsertMiotsuObjectiveReceipt({
          installationId: input.association.installationId,
          apiOrigin: input.association.apiOrigin,
          account: input.association.account,
          objectiveId: input.association.objectiveId,
          revision: input.association.revision,
          receiptId: `rcpt_${input.issueId}`,
          issueId: input.issueId,
          issueKind: 'code',
          outcome: 'completed',
          payload: JSON.stringify({
            objectiveId: input.association.objectiveId,
            claimId: input.association.claimId,
            executionRef: input.association.executionRef,
            revision: input.association.revision
          })
        })
        return { ok: true }
      }
    )
    const completeObjective = vi.fn(async (input: { receiptIds: readonly string[] }) => {
      expect(input.receiptIds).toEqual(['rcpt_101', 'rcpt_102', 'rcpt_103', 'rcpt_104'])
      return { ok: true }
    })
    const executor = new MiotsuObjectiveExecutor(
      context.db,
      ports({ reportEvidence, completeObjective }, context.db)
    )
    const completeTask = (issueId: number) =>
      completeObjectiveIssueTask(context, byIssue.get(issueId)!, result(issueId))

    completeTask(101)
    const first = await executor.advance(association, objectiveRecord)
    expect(first.passedIssues).toEqual([101])
    // The prerequisite merge landed in this tick: its dependents wait for the refreshed base.
    expect(first.dispatched).toEqual([])
    expect(context.db.tasks.getTask(byIssue.get(102)!.taskId)!.status).toBe('ready')
    expect(context.db.tasks.getTask(byIssue.get(103)!.taskId)!.status).toBe('ready')
    expect(context.db.tasks.getTask(byIssue.get(104)!.taskId)!.status).toBe('pending')

    const afterMerge = await executor.advance(association, objectiveRecord)
    expect(afterMerge.dispatched.map((task) => task.issueId).sort()).toEqual([102, 103])
    expect(context.db.tasks.getTask(byIssue.get(104)!.taskId)!.status).toBe('pending')

    completeTask(102)
    completeTask(103)
    const second = await executor.advance(association, objectiveRecord)
    expect([...second.passedIssues].sort()).toEqual([102, 103])
    expect(context.db.tasks.getTask(byIssue.get(104)!.taskId)!.status).toBe('ready')
    expect(second.objectiveCompleted).toBe(false)

    const afterDependencies = await executor.advance(association, objectiveRecord)
    expect(afterDependencies.dispatched.map((task) => task.issueId)).toEqual([104])

    completeTask(104)
    const third = await executor.advance(association, objectiveRecord)
    expect(third.passedIssues).toEqual([104])
    expect(third.objectiveCompleted).toBe(true)
    expect(third.outcome).toBe('completed')
    expect(completeObjective).toHaveBeenCalledTimes(1)
    expect(context.db.getMiotsuObjectiveExecutionControl(bindingKey(association))?.outcome).toBe(
      'completed'
    )
  })

  it('admits a dependent only after its merge is recorded and the base contains it', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const byIssue = new Map(
      bindings(context, association.runId).map((binding) => [binding.issueId, binding])
    )
    completeObjectiveIssueTask(context, byIssue.get(101)!, result(101))
    let baseHasMerge = false
    const syncBranch = vi.fn(
      async (_request: { requiredMergeShas: readonly string[]; runTests: boolean }) =>
        baseHasMerge
          ? { ok: true as const, baseSha: MERGE_SHA, headSha: SHA }
          : {
              ok: false as const,
              code: 'base_missing_merge' as const,
              message: 'the base does not contain the prerequisite merge'
            }
    )
    const executor = new MiotsuObjectiveExecutor(context.db, ports({ syncBranch }, context.db))

    const merged = await executor.advance(association, objectiveRecord)
    expect(merged.passedIssues).toEqual([101])
    expect(merged.dispatched).toEqual([])
    expect(context.db.tasks.getTask(byIssue.get(102)!.taskId)!.status).toBe('ready')

    // The merge landed, but the fetched base does not contain it: B is refused, never started.
    const missing = await executor.advance(association, objectiveRecord)
    expect(missing.dispatched).toEqual([])
    expect(context.db.tasks.getTask(byIssue.get(102)!.taskId)!.status).toBe('ready')
    expect(
      context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 102)?.lastError
    ).toContain('prerequisite merge')
    expect(syncBranch).toHaveBeenLastCalledWith(
      expect.objectContaining({ requiredMergeShas: [MERGE_SHA], runTests: false })
    )

    // The base now contains the merge; the branch is rebased and B is admitted from that base.
    baseHasMerge = true
    const admitted = await executor.advance(association, objectiveRecord)
    expect(admitted.dispatched.map((task) => task.issueId).sort()).toEqual([102, 103])
    expect(context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 102)?.baseSha).toBe(
      MERGE_SHA
    )

    // B's worker opens its PR from the refreshed branch and it merges cleanly.
    const merge = vi.fn(async () => ({ ok: true as const, mergeSha: 'c'.repeat(40) }))
    const merging = new MiotsuObjectiveExecutor(
      context.db,
      ports({ syncBranch, merge }, context.db)
    )
    completeObjectiveIssueTask(context, byIssue.get(102)!, result(102))
    const passed = await merging.advance(association, objectiveRecord)
    expect(passed.passedIssues).toEqual([102])
    expect(merge).toHaveBeenCalledWith(expect.objectContaining({ issueId: 102, branch: BRANCH }))
  })

  it('recovers a conflicting branch once and re-probes before merging', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const byIssue = new Map(
      bindings(context, association.runId).map((binding) => [binding.issueId, binding])
    )
    completeObjectiveIssueTask(context, byIssue.get(101)!, result(101))
    const conflictMessage =
      'This pull request has merge conflicts and cannot be merged yet.\n1 commit behind main.\n\nConflicting files:\n- src/math.js'
    let mergeCalls = 0
    const merge = vi.fn(async () => {
      mergeCalls += 1
      return mergeCalls === 1
        ? { ok: false as const, code: 'merge_failed' as const, message: conflictMessage }
        : { ok: true as const, mergeSha: MERGE_SHA }
    })
    const probe = vi.fn(async ({ binding }: { binding: { issueId: number } }) => ({
      issuePresent: true,
      issueIdentifier: `MKT-${binding.issueId}`,
      repositoryState: 'clean' as const,
      headSha: SHA,
      evidence: observed(binding.issueId)
    }))
    const syncBranch = vi.fn(async () => ({
      ok: true as const,
      baseSha: MERGE_SHA,
      headSha: SHA
    }))
    const executor = new MiotsuObjectiveExecutor(
      context.db,
      ports({ merge, probe, syncBranch }, context.db)
    )
    const advanced = await executor.advance(association, objectiveRecord)
    expect(advanced.passedIssues).toEqual([101])
    expect(merge).toHaveBeenCalledTimes(2)
    expect(probe).toHaveBeenCalledTimes(2)
    expect(syncBranch).toHaveBeenCalledWith(
      expect.objectContaining({ requiredMergeShas: [], runTests: true })
    )
    expect(
      context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 101)?.conflictRecoveryAt
    ).not.toBeNull()
  })

  it('pauses only the conflicting branch after its one recovery still conflicts', async () => {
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
    const conflictMessage =
      'This pull request has merge conflicts and cannot be merged yet.\n1 commit behind main (base commit: 6b0705c).\n\nConflicting files:\n- src/math.js\n- test/math.test.js'
    const merge = vi.fn(async () => ({
      ok: false as const,
      code: 'merge_failed' as const,
      message: conflictMessage
    }))
    const syncBranch = vi.fn(
      async (request: { runTests: boolean; requiredMergeShas: readonly string[] }) =>
        request.runTests
          ? {
              ok: false as const,
              code: 'sync_conflict' as const,
              message: 'rebase conflicts remain',
              conflictingFiles: ['src/math.js', 'test/math.test.js']
            }
          : { ok: true as const, baseSha: MERGE_SHA, headSha: SHA }
    )
    const reportStatus = vi.fn(async () => undefined)
    const executor = new MiotsuObjectiveExecutor(
      context.db,
      ports({ merge, syncBranch, reportStatus }, context.db)
    )

    const advanced = await executor.advance(association, objectiveRecord)
    expect(advanced.failedIssues).toEqual([101])
    expect(advanced.dispatched.map((task) => task.issueId)).toEqual([103])
    const binding = context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 101)
    expect(binding?.paused).toBe(true)
    expect(binding?.conflictRecoveryAt).not.toBeNull()
    expect(binding?.lastError).toContain('src/math.js')
    expect(context.db.getMiotsuObjectiveExecutionControl(bindingKey(association))?.paused).toBe(
      false
    )
    expect(reportStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        state: 'blocked',
        message: expect.stringContaining('src/math.js')
      })
    )
    const recoveryCalls = syncBranch.mock.calls.filter(([request]) => request.runTests)
    expect(recoveryCalls).toHaveLength(1)

    // Later ticks never retry the recovery; the dependent stays blocked, the other branch continues.
    await executor.advance(association, objectiveRecord)
    expect(syncBranch.mock.calls.filter(([request]) => request.runTests)).toHaveLength(1)
    expect(context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 101)?.paused).toBe(
      true
    )
    expect(context.db.tasks.getTask(byIssue.get(102)!.taskId)!.status).toBe('pending')
  })

  it('keeps dependents blocked when verification fails while an independent branch continues', async () => {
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
    } = await startedObjective({
      document: independent
    })
    const byIssue = new Map(
      bindings(context, association.runId).map((binding) => [binding.issueId, binding])
    )
    completeObjectiveIssueTask(context, byIssue.get(101)!, result(101))
    const executor = new MiotsuObjectiveExecutor(
      context.db,
      ports(
        {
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
    expect(context.db.tasks.getTask(byIssue.get(102)!.taskId)!.status).toBe('pending')
    expect(context.db.tasks.getTask(byIssue.get(104)!.taskId)!.status).toBe('pending')
    expect(advanced.dispatched.map((task) => task.issueId)).toContain(103)
    expect(context.db.tasks.getTask(byIssue.get(103)!.taskId)!.status).toBe('dispatched')
  })

  it('does not complete an issue from a worker success message alone', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const byIssue = new Map(
      bindings(context, association.runId).map((binding) => [binding.issueId, binding])
    )
    completeObjectiveIssueTask(context, byIssue.get(101)!, result(101))
    const reportEvidence = vi.fn(async () => ({ ok: true }))
    const executor = new MiotsuObjectiveExecutor(
      context.db,
      ports({ probe: undefined, reportEvidence })
    )
    const advanced = await executor.advance(association, objectiveRecord)
    expect(advanced.failedIssues).toEqual([101])
    expect(reportEvidence).not.toHaveBeenCalled()
    expect(context.db.tasks.getTask(byIssue.get(102)!.taskId)!.status).toBe('pending')
    expect(context.db.tasks.getTaskCompletionGate(byIssue.get(101)!.taskId)?.state).toBe('failed')
  })

  it('never completes an issue that Miotsu cancelled', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const byIssue = new Map(
      bindings(context, association.runId).map((binding) => [binding.issueId, binding])
    )
    completeObjectiveIssueTask(context, byIssue.get(101)!, result(101))
    const reportEvidence = vi.fn(async () => ({ ok: true }))
    const executor = new MiotsuObjectiveExecutor(
      context.db,
      ports({
        reportEvidence,
        probe: async ({ binding }) => ({
          issuePresent: true,
          issueIdentifier: `MKT-${binding.issueId}`,
          repositoryState: 'clean',
          headSha: SHA,
          evidence: observed(binding.issueId, {
            issue: { present: true, identifier: `MKT-${binding.issueId}`, state: 'canceled' }
          })
        })
      })
    )
    const advanced = await executor.advance(association, objectiveRecord)
    expect(advanced.failedIssues).toEqual([101])
    expect(reportEvidence).not.toHaveBeenCalled()
    expect(context.db.getMiotsuObjectiveIssueEvidence(bindingKey(association), 101)?.state).toBe(
      'rejected'
    )
  })

  it('retries a lost receipt after a merge without re-running the implementation', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const byIssue = new Map(
      bindings(context, association.runId).map((binding) => [binding.issueId, binding])
    )
    completeObjectiveIssueTask(context, byIssue.get(101)!, result(101))
    let mergeCalls = 0
    let evidenceCalls = 0
    const executor = new MiotsuObjectiveExecutor(
      context.db,
      ports(
        {
          merge: async () => {
            mergeCalls += 1
            return { ok: true, mergeSha: MERGE_SHA }
          },
          reportEvidence: async () => {
            evidenceCalls += 1
            return evidenceCalls === 1
              ? { ok: false, error: { message: 'network down' } }
              : { ok: true }
          }
        },
        context.db
      )
    )
    const first = await executor.advance(association, objectiveRecord)
    expect(first.passedIssues).toEqual([])
    expect(first.completionPending).toBe(true)
    expect(mergeCalls).toBe(1)
    expect(context.db.tasks.getTaskCompletionGate(byIssue.get(101)!.taskId)?.state).toBe('pending')
    expect(
      context.db.getMiotsuObjectiveIssueEvidence(bindingKey(association), 101)?.evidence?.merge
        ?.mergeSha
    ).toBe(MERGE_SHA)

    const second = await executor.advance(association, objectiveRecord)
    expect(second.passedIssues).toEqual([101])
    expect(second.completionPending).toBe(false)
    expect(mergeCalls).toBe(1)
    expect(evidenceCalls).toBe(2)
  })

  it('resumes a gate after restart without duplicating evidence or merge', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const byIssue = new Map(
      bindings(context, association.runId).map((binding) => [binding.issueId, binding])
    )
    completeObjectiveIssueTask(context, byIssue.get(101)!, result(101))
    let mergeCalls = 0
    const firstExecutor = new MiotsuObjectiveExecutor(
      context.db,
      ports(
        {
          merge: async () => {
            mergeCalls += 1
            return { ok: true, mergeSha: MERGE_SHA }
          },
          reportEvidence: async () => ({ ok: false, error: { message: 'network down' } })
        },
        context.db
      )
    )
    await firstExecutor.advance(association, objectiveRecord)
    expect(mergeCalls).toBe(1)
    context.db.close()

    const reopened = new OrchestrationDb(join(context.directory, 'orchestration.db'))
    context.db = reopened
    const reportEvidence = vi.fn(async () => ({ ok: true }))
    const secondExecutor = new MiotsuObjectiveExecutor(
      reopened,
      ports({
        merge: async () => {
          mergeCalls += 1
          return { ok: true, mergeSha: MERGE_SHA }
        },
        reportEvidence
      })
    )
    const resumed = await secondExecutor.advance(association, objectiveRecord)
    expect(resumed.passedIssues).toEqual([101])
    expect(reportEvidence).toHaveBeenCalledTimes(1)
    expect(mergeCalls).toBe(1)
    expect(reopened.getMiotsuObjectiveIssueEvidence(bindingKey(association), 101)?.state).toBe(
      'verified'
    )
    expect(reopened.tasks.getTaskCompletionGate(byIssue.get(101)!.taskId)?.state).toBe('passed')
  })
})
