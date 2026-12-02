import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  MiotsuObjectiveObservedEvidence,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation
} from '../../../shared/miotsu/miotsu-objective-types'
import { MiotsuObjectiveExecutor } from './miotsu-objective-executor'
import { createObjectiveTestContext } from './miotsu-objective-test-fixture'
import {
  BRANCH,
  MERGE_SHA,
  OBJECTIVE_ID,
  SHA,
  bindingKey,
  bindings,
  observed,
  objective,
  ports
} from './miotsu-objective-executor-test-data'
import { createRootDispatch } from '../../runtime/orchestration/db/root-dispatch-test-fixture'
import { readIndependentObjectiveReview } from './miotsu-objective-review-provenance'

let cleanup: (() => Promise<void>) | null = null

afterEach(async () => {
  await cleanup?.()
  cleanup = null
})

async function startedObjective(overrides: Partial<MiotsuObjectiveRecord> = {}): Promise<{
  context: Awaited<ReturnType<typeof createObjectiveTestContext>>
  association: MiotsuObjectiveRunAssociation
  objective: MiotsuObjectiveRecord
}> {
  const context = await createObjectiveTestContext({ objective: objective(overrides) })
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

function complete(context: Awaited<ReturnType<typeof createObjectiveTestContext>>, taskId: string) {
  context.db.updateTaskStatus(taskId, 'completed', JSON.stringify({ outcome: 'completed' }))
}

describe('Miotsu objective production adapters', () => {
  it('refuses an observed identifier that differs from the pinned graph identifier', async () => {
    const base = objective()
    const {
      context,
      association,
      objective: objectiveRecord
    } = await startedObjective({
      document: {
        ...base.document,
        nodes: base.document.nodes.map((node) =>
          node.issueId === 101 ? { ...node, identifier: 'MKT-999' } : node
        )
      }
    })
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
          evidence: observed(101)
        })
      })
    )
    const advanced = await executor.advance(association, objectiveRecord)
    expect(advanced.failedIssues).toEqual([101])
    expect(
      context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 101)?.lastError
    ).toContain('MKT-101')
  })

  it('dispatches a Task once and records the dispatch id durably', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const dispatchIds: string[] = []
    const executor = new MiotsuObjectiveExecutor(
      context.db,
      ports(
        {
          dispatch: async (task) => {
            const dispatch = createRootDispatch(context.db, task.taskId, `agent-${task.issueId}`)
            dispatchIds.push(dispatch.id)
            return { ok: true, dispatchId: dispatch.id }
          }
        },
        context.db
      )
    )
    const first = await executor.advance(association, objectiveRecord)
    expect(first.dispatched.map((task) => task.issueId)).toEqual([101])
    expect(dispatchIds).toHaveLength(1)
    expect(
      bindings(context, association.runId).find((binding) => binding.issueId === 101)?.dispatchId
    ).toBe(dispatchIds[0])
    await executor.advance(association, objectiveRecord)
    expect(dispatchIds).toHaveLength(1)
  })

  it('does not let a retry start beside a live Dispatch on the same Task', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const executor = new MiotsuObjectiveExecutor(context.db, ports({}, context.db))
    await executor.advance(association, objectiveRecord)
    const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
    context.db.updateTaskStatus(binding.taskId, 'failed', JSON.stringify({ reason: 'worker exit' }))
    // A worker whose Task settled while its Dispatch is still live: a retry must wait, not start.
    context.db.db
      .prepare(`UPDATE dispatch_contexts SET status = 'dispatched' WHERE id = ?`)
      .run(binding.dispatchId)
    const retried = executor.retry(association, 101)
    expect(retried?.bindings.find((entry) => entry.issueId === 101)?.attempts).toBe(0)
    expect(context.db.getTask(binding.taskId)?.status).toBe('failed')
  })

  it('writes a probe observation the gate accepts, keyed by the issue Task', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
    complete(context, binding.taskId)
    const probe = vi.fn(async () => ({
      issuePresent: true,
      issueIdentifier: 'MKT-101',
      repositoryState: 'clean' as const,
      headSha: SHA,
      evidence: observed(101)
    }))
    const executor = new MiotsuObjectiveExecutor(context.db, ports({ probe }))
    const advanced = await executor.advance(association, objectiveRecord)
    expect(advanced.passedIssues).toEqual([101])
    const evidence = context.db.getMiotsuObjectiveIssueEvidence(bindingKey(association), 101)
    expect(evidence?.state).toBe('verified')
    expect(evidence?.taskId).toBe(binding.taskId)
    expect(evidence?.evidence?.implementation?.headSha).toBe(SHA)
    expect(probe).toHaveBeenCalledTimes(1)
  })

  it('refuses a partial observation instead of completing the issue', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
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
          evidence: observed(101, { implementation: undefined, tests: [] })
        })
      })
    )
    const advanced = await executor.advance(association, objectiveRecord)
    expect(advanced.failedIssues).toEqual([101])
    expect(context.db.getMiotsuObjectiveIssueEvidence(bindingKey(association), 101)?.state).toBe(
      'rejected'
    )
    expect(context.db.getTask(binding.taskId)?.status).toBe('failed')
    expect(context.db.getTaskCompletionGate(binding.taskId)?.state).toBe('failed')
  })

  it('ignores a review written by the implementation worker and accepts another agent', async () => {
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
    complete(context, implementation.id)
    const review = context.db.createTask({ spec: 'Review it', runId })
    const reviewDispatch = context.db.createStartingWorkerDispatch({
      taskId: review.id,
      taskRunId: runId,
      creator: { kind: 'system' },
      maxDepth: 10,
      startOptions: { agent: 'codex' }
    })
    context.db.abandonWorkerDispatch(reviewDispatch.dispatch.id, 'test-runtime')
    context.db.updateTaskStatus(
      review.id,
      'completed',
      JSON.stringify({
        review: { verdict: 'approve', headSha: SHA, ref: 'https://code.example.test/review/1' },
        findings: []
      })
    )
    expect(
      readIndependentObjectiveReview(context.db, {
        runId,
        implementationTaskId: implementation.id,
        implementationHeadSha: SHA
      }).ok
    ).toBe(false)

    const independent = context.db.createTask({ spec: 'Review it independently', runId })
    const independentDispatch = context.db.createStartingWorkerDispatch({
      taskId: independent.id,
      taskRunId: runId,
      creator: { kind: 'system' },
      maxDepth: 10,
      startOptions: { agent: 'claude' }
    })
    context.db.abandonWorkerDispatch(independentDispatch.dispatch.id, 'test-runtime')
    context.db.updateTaskStatus(
      independent.id,
      'completed',
      JSON.stringify({
        review: { verdict: 'approve', headSha: SHA, ref: 'https://code.example.test/review/2' },
        findings: []
      })
    )
    const accepted = readIndependentObjectiveReview(context.db, {
      runId,
      implementationTaskId: implementation.id,
      implementationHeadSha: SHA
    })
    expect(accepted.ok).toBe(true)
    if (accepted.ok) {
      expect(accepted.review.verdict).toBe('approve')
      expect(accepted.review.ref).toBe('https://code.example.test/review/2')
    }
  })

  it('accepts a genuine worker review task and keeps an open finding open', async () => {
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
    complete(context, implementation.id)
    const review = context.db.createTask({ spec: 'Review it', runId })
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
        provenance: 'worker_report',
        outcome: 'completed',
        messageId: 'msg_review_1',
        subject: 'Review done',
        body: `Verdict: approve\nCommit: ${SHA}\nNo blocking findings.`
      })
    )
    const accepted = readIndependentObjectiveReview(context.db, {
      runId,
      implementationTaskId: implementation.id,
      implementationHeadSha: SHA
    })
    expect(accepted.ok).toBe(true)
    if (accepted.ok) {
      expect(accepted.review.verdict).toBe('approve')
      expect(accepted.review.ref).toBe('worker_report:msg_review_1')
    }

    // A report that does not cite a commit is an observation error, never an approval.
    const noCommit = context.db.createTask({ spec: 'Review without a commit', runId })
    const noCommitDispatch = context.db.createStartingWorkerDispatch({
      taskId: noCommit.id,
      taskRunId: runId,
      creator: { kind: 'system' },
      maxDepth: 10,
      startOptions: { agent: 'claude' }
    })
    context.db.abandonWorkerDispatch(noCommitDispatch.dispatch.id, 'test-runtime')
    context.db.updateTaskStatus(
      noCommit.id,
      'completed',
      JSON.stringify({
        provenance: 'worker_report',
        outcome: 'completed',
        messageId: 'msg_review_2',
        subject: 'Review done',
        body: 'Verdict: approve'
      })
    )
    const withoutCommit = readIndependentObjectiveReview(context.db, {
      runId,
      implementationTaskId: noCommit.id,
      implementationHeadSha: SHA
    })
    expect(withoutCommit.ok).toBe(false)
  })

  it('does not resolve an open review finding when the verdict approves', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const runId = association.runId
    const review = context.db.createTask({ spec: 'Review it', runId })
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
        review: { verdict: 'approve', headSha: SHA, ref: 'https://code.example.test/review/3' },
        findings: [{ id: 'F1', severity: 'blocking', status: 'open', summary: 'Not fixed' }]
      })
    )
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
    const read = readIndependentObjectiveReview(context.db, {
      runId,
      implementationTaskId: implementation.id,
      implementationHeadSha: SHA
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

  it('fences the merge when the lease is lost during an awaited probe', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
    complete(context, binding.taskId)
    const merge = vi.fn(async () => ({ ok: true as const, mergeSha: MERGE_SHA }))
    const executor = new MiotsuObjectiveExecutor(
      context.db,
      ports({
        probe: async () => {
          context.db.db
            .prepare(
              `UPDATE miotsu_objective_leases SET expires_at = 0
               WHERE installation_id = ? AND api_origin = ? AND account = ?
                 AND objective_id = ? AND revision = ?`
            )
            .run(
              association.installationId,
              association.apiOrigin,
              association.account,
              association.objectiveId,
              association.revision
            )
          return {
            issuePresent: true,
            issueIdentifier: 'MKT-101',
            repositoryState: 'clean',
            headSha: SHA,
            evidence: observed(101)
          }
        },
        merge
      })
    )
    const advanced = await executor.advance(association, objectiveRecord)
    expect(merge).not.toHaveBeenCalled()
    expect(advanced.pausedIssues).toEqual([101])
  })

  it('re-probes a moved head instead of merging the stale one', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
    complete(context, binding.taskId)
    const moved = 'c'.repeat(40)
    let probes = 0
    const heads: string[] = []
    const executor = new MiotsuObjectiveExecutor(
      context.db,
      ports({
        probe: async () => {
          probes += 1
          const head = probes === 1 ? SHA : moved
          const evidence: MiotsuObjectiveObservedEvidence = {
            ...observed(101),
            repository: { state: 'clean', baseBranch: 'main', headSha: head },
            implementation: {
              ...observed(101).implementation!,
              headSha: head,
              prRefs: [
                {
                  url: 'https://code.example.test/acme/miotsu/pull/101',
                  number: 101,
                  headSha: head
                }
              ]
            },
            checks: [{ name: 'ci', status: 'passed', headSha: head }],
            tests: [{ command: 'unit', status: 'passed', headSha: head }]
          }
          return {
            issuePresent: true,
            issueIdentifier: 'MKT-101',
            repositoryState: 'clean',
            headSha: head,
            evidence
          }
        },
        merge: async (request) => {
          heads.push(request.expectedHeadSha)
          return heads.length === 1
            ? { ok: false, code: 'head_moved', message: 'head moved' }
            : { ok: true, mergeSha: MERGE_SHA, targetBranch: 'main' }
        }
      })
    )
    const advanced = await executor.advance(association, objectiveRecord)
    expect(advanced.passedIssues).toEqual([101])
    expect(probes).toBe(2)
    expect(heads).toEqual([SHA, moved])
  })

  it('pauses without merging when the objective does not authorize it', async () => {
    const {
      context,
      association,
      objective: objectiveRecord
    } = await startedObjective({
      merge: { authorized: false, method: 'squash', requiredChecks: [], requireReview: true }
    })
    const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
    complete(context, binding.taskId)
    const merge = vi.fn(async () => ({ ok: true as const, mergeSha: MERGE_SHA }))
    const executor = new MiotsuObjectiveExecutor(context.db, ports({ merge }))
    const advanced = await executor.advance(association, objectiveRecord)
    expect(advanced.pausedIssues).toEqual([101])
    expect(merge).not.toHaveBeenCalled()
  })

  it('refuses with a named capability when the probe adapter is missing', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
    complete(context, binding.taskId)
    const executor = new MiotsuObjectiveExecutor(context.db, {
      ...ports(),
      probe: undefined
    })
    const advanced = await executor.advance(association, objectiveRecord)
    expect(advanced.failedIssues).toEqual([101])
    expect(
      context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 101)?.lastError
    ).toContain('probe unavailable')
  })

  it('refuses with a named capability when the merge adapter is missing', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
    complete(context, binding.taskId)
    const executor = new MiotsuObjectiveExecutor(context.db, {
      ...ports(),
      merge: undefined
    })
    await executor.advance(association, objectiveRecord)
    expect(
      context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 101)?.lastError
    ).toContain('merge unavailable')
  })

  it('fences the merge when the run is cancelled during an awaited probe', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const binding = bindings(context, association.runId).find((entry) => entry.issueId === 101)!
    complete(context, binding.taskId)
    const merge = vi.fn(async () => ({ ok: true as const, mergeSha: MERGE_SHA }))
    const executor = new MiotsuObjectiveExecutor(context.db, {
      ...ports({
        probe: async () => {
          executor.cancel(association, 'principal cancelled', 'cancel-during-probe')
          return {
            issuePresent: true,
            issueIdentifier: 'MKT-101',
            repositoryState: 'clean',
            headSha: SHA,
            evidence: observed(101)
          }
        },
        merge
      })
    })
    const advanced = await executor.advance(association, objectiveRecord)
    expect(merge).not.toHaveBeenCalled()
    expect(advanced.cancelled).toBe(true)
  })
})
