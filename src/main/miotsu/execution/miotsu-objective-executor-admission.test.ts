import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { createRootDispatch } from '../../runtime/orchestration/db/root-dispatch-test-fixture'
import { claimTaskForStart } from '../../runtime/orchestration/db/tasks/task-start-claim'
import { bindMiotsuObjectiveExecution } from './miotsu-objective-execution-binding'
import { MiotsuObjectiveExecutor } from './miotsu-objective-executor'
import { createObjectiveTestContext } from './miotsu-objective-test-fixture'
import {
  BRANCH,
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

describe('Miotsu objective dispatch admission', () => {
  it('plans approved prerequisites that the document omits and never chains them together', async () => {
    const base = objective({}, [101, 102, 103])
    const documentWithoutPrerequisites: MiotsuObjectiveDocument = {
      ...base.document,
      nodes: base.document.nodes.filter((node) => node.issueId !== 101 && node.issueId !== 103)
    }
    const { context, association } = await startedObjective(
      {
        document: documentWithoutPrerequisites,
        requiredWork: [101, 102, 103].map((issueId) => ({
          issueId,
          issueKind: 'code' as const
        })),
        acceptanceCriteria: [101, 102, 103].map((issueId) => ({
          issueId,
          criteria: [`Acceptance ${issueId}`]
        })),
        approvedPrerequisites: [
          { issueId: 101, approvedBy: 'user-7', approvedAt: '2026-12-02T08:00:00Z' },
          { issueId: 103, approvedBy: 'user-7', approvedAt: '2026-12-02T08:00:00Z' }
        ],
        repositories: [
          {
            repositoryRef: 'acme/miotsu',
            baseBranch: 'main',
            allowedPaths: ['src/**'],
            issueIds: [101, 102, 103]
          }
        ]
      },
      [101, 102, 103]
    )
    const byIssue = new Map(
      bindings(context, association.runId).map((binding) => [binding.issueId, binding])
    )
    expect(JSON.parse(context.db.tasks.getTask(byIssue.get(101)!.taskId)!.deps)).toEqual([])
    expect(JSON.parse(context.db.tasks.getTask(byIssue.get(103)!.taskId)!.deps)).toEqual([])
    expect(JSON.parse(context.db.tasks.getTask(byIssue.get(102)!.taskId)!.deps).sort()).toEqual(
      [byIssue.get(101)!.taskId, byIssue.get(103)!.taskId].sort()
    )
  })

  it('refuses to dispatch without a launch adapter and leaves the Task undispatched', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const executor = new MiotsuObjectiveExecutor(context.db, ports())
    const advanced = await executor.advance(association, objectiveRecord)
    expect(advanced.dispatched).toEqual([])
    expect(advanced.paused).toBe(true)
    const task = context.db.tasks.getTask(bindings(context, association.runId)[0]!.taskId)!
    expect(task.status).toBe('ready')
    expect(advanced.dispatchFailure).toContain('dispatch unavailable')
    // A local gap blocks the attempt locally and stays retryable; it does not fail the revision.
    expect(context.db.getMiotsuObjectiveExecutionControl(bindingKey(association))?.paused).toBe(
      false
    )
  })

  it('renews a launch lease and rejects a stale holder write', async () => {
    const { context, association } = await startedObjective()
    const issueId = bindings(context, association.runId)[0]!.issueId
    const key = bindingKey(association)
    const t0 = Date.parse('2026-12-06T09:00:00.000Z')
    const leaseMs = 120_000
    expect(
      context.db.reserveMiotsuObjectiveIssueDispatch(key, issueId, 'pending:a', leaseMs, t0)
    ).toBe(true)
    // A renewal before the cutoff keeps the lease beyond the first expiry.
    expect(
      context.db.renewMiotsuObjectiveIssueDispatch(key, issueId, 'pending:a', t0 + 90_000)
    ).toBe(true)
    expect(
      context.db.reserveMiotsuObjectiveIssueDispatch(
        key,
        issueId,
        'pending:b',
        leaseMs,
        t0 + 150_000
      )
    ).toBe(false)
    // Once the renewed lease is stale, a second holder wins and the first cannot write.
    expect(
      context.db.reserveMiotsuObjectiveIssueDispatch(
        key,
        issueId,
        'pending:b',
        leaseMs,
        t0 + 300_000
      )
    ).toBe(true)
    expect(
      context.db.completeMiotsuObjectiveIssueDispatch(key, issueId, 'pending:a', 'ctx-old')
    ).toBe(false)
    expect(
      context.db.completeMiotsuObjectiveIssueDispatch(key, issueId, 'pending:b', 'ctx-new')
    ).toBe(true)
    expect(context.db.getMiotsuObjectiveIssueBinding(key, issueId)?.dispatchId).toBe('ctx-new')
  })

  it('launches once when two advances reserve the same Task', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    let calls = 0
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const executor = new MiotsuObjectiveExecutor(
      context.db,
      ports(
        {
          dispatch: async (task) => {
            calls += 1
            await gate
            const created = createRootDispatch(context.db, task.taskId, 'agent')
            return { ok: true as const, dispatchId: created.id }
          }
        },
        context.db
      )
    )
    const first = executor.advance(association, objectiveRecord)
    const second = executor.advance(association, objectiveRecord)
    await vi.waitFor(() => expect(calls).toBe(1))
    release()
    await Promise.all([first, second])
    expect(calls).toBe(1)
  })

  it('lets only one reserve win while a launch lease is live', async () => {
    const { context, association } = await startedObjective()
    const issueId = bindings(context, association.runId)[0]!.issueId
    const key = bindingKey(association)
    expect(context.db.reserveMiotsuObjectiveIssueDispatch(key, issueId, 'pending:task-a')).toBe(
      true
    )
    expect(context.db.reserveMiotsuObjectiveIssueDispatch(key, issueId, 'pending:task-b')).toBe(
      false
    )
  })

  it('holds distinct dispatch slots for two eligible siblings', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const byIssue = new Map(
      bindings(context, association.runId).map((binding) => [binding.issueId, binding])
    )
    completeObjectiveIssueTask(context, byIssue.get(101)!, result(101))
    const dispatched: string[] = []
    const executor = new MiotsuObjectiveExecutor(
      context.db,
      ports(
        {
          dispatch: async (task) => {
            dispatched.push(task.taskId)
            const dispatch = createRootDispatch(context.db, task.taskId, `agent-${task.issueId}`)
            return { ok: true as const, dispatchId: dispatch.id }
          }
        },
        context.db
      )
    )
    await executor.advance(association, objectiveRecord)
    // Dependents are not admitted in the tick that merged their prerequisite.
    expect(dispatched).toEqual([])
    await executor.advance(association, objectiveRecord)
    expect(dispatched.sort()).toEqual([byIssue.get(102)!.taskId, byIssue.get(103)!.taskId].sort())
    expect(context.db.tasks.getTask(byIssue.get(104)!.taskId)!.status).toBe('pending')
  })

  it('completes non-code work without a pull request or merge artifact', async () => {
    const {
      context,
      association,
      objective: objectiveRecord
    } = await startedObjective(
      {
        requiredWork: [{ issueId: 101, issueKind: 'non_code' }],
        acceptanceCriteria: [{ issueId: 101, criteria: ['Acceptance 101'] }],
        verification: { criteria: ['Tests pass'], requiredTests: [], requireCi: false }
      },
      [101]
    )
    const byIssue = new Map(
      bindings(context, association.runId).map((binding) => [binding.issueId, binding])
    )
    completeObjectiveIssueTask(context, byIssue.get(101)!, result(101))
    const merge = vi.fn(async () => ({ ok: true as const, mergeSha: MERGE_SHA }))
    const executor = new MiotsuObjectiveExecutor(
      context.db,
      ports({
        merge,
        probe: async ({ binding }) => ({
          issuePresent: true,
          issueIdentifier: `MKT-${binding.issueId}`,
          repositoryState: 'clean',
          headSha: SHA,
          evidence: observed(binding.issueId, {
            implementation: undefined,
            tests: [],
            criteria: [
              { criterion: 'Tests pass', verified: true },
              { criterion: 'Acceptance 101', verified: true }
            ]
          })
        })
      })
    )
    const advanced = await executor.advance(association, objectiveRecord)
    expect(merge).not.toHaveBeenCalled()
    expect(advanced.passedIssues).toEqual([101])
    expect(context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 101)?.gateState).toBe(
      'passed'
    )
  })

  it('refuses a partial observed completion for a code issue', async () => {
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
          evidence: observed(binding.issueId, { tests: [] })
        })
      })
    )
    const advanced = await executor.advance(association, objectiveRecord)
    expect(advanced.failedIssues).toEqual([101])
    expect(reportEvidence).not.toHaveBeenCalled()
    expect(context.db.tasks.getTaskCompletionGate(byIssue.get(101)!.taskId)?.state).toBe('failed')
  })

  it('checks dependency, issue and head preconditions before merging', async () => {
    const merge = vi.fn(async () => ({ ok: true as const, mergeSha: MERGE_SHA }))
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const byIssue = new Map(
      bindings(context, association.runId).map((binding) => [binding.issueId, binding])
    )
    completeObjectiveIssueTask(context, byIssue.get(102)!, result(102))
    const executor = new MiotsuObjectiveExecutor(context.db, ports({ merge }))
    const advanced = await executor.advance(association, objectiveRecord)
    expect(merge).not.toHaveBeenCalled()
    expect(advanced.failedIssues).toEqual([102])
    expect(
      context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 102)?.lastError
    ).toContain('dependency_gate_pending')
  })

  it('retries only once per action id and reopens with a fresh action id', async () => {
    const { context, association } = await startedObjective()
    const task = context.db.tasks.getTask(bindings(context, association.runId)[0]!.taskId)!
    const executor = new MiotsuObjectiveExecutor(context.db, ports())
    context.db.taskStatus.updateTaskStatus(task.id, 'failed', JSON.stringify({ code: 'crash' }))
    executor.retry(association, 101, 'retry-a')
    context.db.taskStatus.updateTaskStatus(
      task.id,
      'failed',
      JSON.stringify({ code: 'crash again' })
    )
    const sameAction = executor.retry(association, 101, 'retry-a')
    expect(sameAction?.bindings.find((binding) => binding.issueId === 101)?.attempts).toBe(1)
    expect(context.db.tasks.getTask(task.id)!.status).toBe('failed')
    executor.retry(association, 101, 'retry-b')
    expect(context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 101)?.attempts).toBe(
      2
    )
    expect(context.db.tasks.getTask(task.id)!.status).toBe('ready')
    // A, B, then A again is still a replay of A, not a third retry.
    context.db.taskStatus.updateTaskStatus(
      task.id,
      'failed',
      JSON.stringify({ code: 'third crash' })
    )
    executor.retry(association, 101, 'retry-a')
    expect(context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 101)?.attempts).toBe(
      2
    )
    expect(context.db.tasks.getTask(task.id)!.status).toBe('failed')
  })

  it('rechecks a prerequisite gate on retry instead of returning early', async () => {
    const { context, association } = await startedObjective()
    const byIssue = new Map(
      bindings(context, association.runId).map((binding) => [binding.issueId, binding])
    )
    context.db.taskStatus.updateTaskStatus(
      byIssue.get(102)!.taskId,
      'failed',
      JSON.stringify({ code: 'crash' })
    )
    const executor = new MiotsuObjectiveExecutor(context.db, ports())
    expect(() => executor.retry(association, 102, 'retry-with-pending-dependency')).toThrow(
      /completion gate of issue 101/i
    )
    expect(context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 102)?.attempts).toBe(
      0
    )
  })

  it('refuses local, direct, retry and remote admission once the objective is paused', async () => {
    const { context, association } = await startedObjective()
    const binding = bindings(context, association.runId)[0]!
    const task = context.db.tasks.getTask(binding.taskId)!
    const executor = new MiotsuObjectiveExecutor(context.db, ports())
    executor.pause(association, 'operator paused', 'pause-admission')
    expect(() =>
      context.db.dispatches.createDispatchContext({
        taskId: task.id,
        assigneeHandle: 'agent-paused',
        creator: { kind: 'system' },
        maxDepth: 5
      })
    ).toThrow(/paused/i)
    expect(() => context.db.taskStatus.updateTaskStatus(task.id, 'dispatched')).toThrow(/paused/i)
    expect(() => claimTaskForStart(context.db, task, { onServer: 'server-a' })).toThrow(/paused/i)
    context.db.taskStatus.updateTaskStatus(task.id, 'failed', JSON.stringify({ code: 'crash' }))
    expect(() => executor.retry(association, binding.issueId, 'retry-after-pause')).toThrow(
      /paused/i
    )
  })

  it('refuses to place an objective Task on a remote store that cannot recheck its gate', async () => {
    const { context, association } = await startedObjective()
    const binding = bindings(context, association.runId)[0]!
    const task = context.db.tasks.getTask(binding.taskId)!
    expect(() => claimTaskForStart(context.db, task, { onServer: 'server-a' })).toThrow(
      /remote server/i
    )
  })

  it('adopts the mapping another connection persisted instead of creating surplus Tasks', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const second = new OrchestrationDb(join(context.directory, 'orchestration.db'))
    try {
      context.db.db.prepare('DELETE FROM miotsu_objective_issue_bindings').run()
      context.db.db.prepare('DELETE FROM task_completion_gates').run()
      context.db.db.prepare('DELETE FROM tasks').run()
      const sqlite = context.db.db
      const exec = sqlite.exec.bind(sqlite)
      let raced = false
      vi.spyOn(sqlite, 'exec').mockImplementation((sql: string) => {
        if (!raced && sql === 'BEGIN IMMEDIATE') {
          raced = true
          const other = bindMiotsuObjectiveExecution(second, association, objectiveRecord)
          expect(other.ok).toBe(true)
        }
        return exec(sql)
      })
      const bound = bindMiotsuObjectiveExecution(context.db, association, objectiveRecord)
      expect(bound.ok).toBe(true)
      expect(context.db.tasks.listTasks({ runId: association.runId })).toHaveLength(4)
      expect(context.db.listMiotsuObjectiveIssueBindings(bindingKey(association))).toHaveLength(4)
    } finally {
      second.close()
    }
  })
})
