import { afterEach, describe, expect, it, vi } from 'vitest'
import { MiotsuObjectiveExecutor } from './miotsu-objective-executor'
import { createObjectiveTestContext } from './miotsu-objective-test-fixture'
import {
  BRANCH,
  OBJECTIVE_ID,
  bindingKey,
  bindings,
  completeObjectiveIssueTask,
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

describe('objective issue transition at its own gate', () => {
  it('transitions A at its gate before unlocking B', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const byIssue = new Map(
      bindings(context, association.runId).map((binding) => [binding.issueId, binding])
    )
    completeObjectiveIssueTask(context, byIssue.get(101)!, result(101))
    const seen: { issueId: number; principalId: string; dependentStatus: string }[] = []
    const transitionIssue = vi.fn(
      async ({ issueId, principalId }: { issueId: number; principalId: string }) => {
        seen.push({
          issueId,
          principalId,
          dependentStatus: context.db.getTask(byIssue.get(102)!.taskId)!.status
        })
        return {
          ok: true as const,
          transition: {
            issueId,
            toStateId: 'done',
            stateId: 'done',
            stateName: 'Done',
            transitionedAt: '2026-12-02T12:05:00Z'
          }
        }
      }
    )
    const executor = new MiotsuObjectiveExecutor(context.db, ports({ transitionIssue }, context.db))

    const advanced = await executor.advance(association, objectiveRecord)
    expect(advanced.passedIssues).toEqual([101])
    expect(seen).toEqual([{ issueId: 101, principalId: 'user-7', dependentStatus: 'pending' }])
    expect(
      context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 101)?.transition?.stateId
    ).toBe('done')
    expect(context.db.getTask(byIssue.get(102)!.taskId)!.status).toBe('ready')
  })

  it('leaves A incomplete and B blocked when the Planning transition is refused', async () => {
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
    const transitionIssue = vi.fn(async () => ({
      ok: false as const,
      message: 'insufficient_scope: issue:transition'
    }))
    const executor = new MiotsuObjectiveExecutor(context.db, ports({ transitionIssue }, context.db))

    const advanced = await executor.advance(association, objectiveRecord)
    expect(advanced.passedIssues).toEqual([])
    expect(advanced.pausedIssues).toEqual([101])
    expect(transitionIssue).toHaveBeenCalledTimes(2)
    const binding = context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 101)
    expect(binding?.gateState).toBe('failed')
    expect(binding?.paused).toBe(true)
    expect(binding?.transition).toBeNull()
    expect(binding?.lastError).toContain('issue_transition_refused')
    expect(binding?.lastError).toContain('issue:transition')
    expect(context.db.getTask(byIssue.get(101)!.taskId)!.status).toBe('failed')
    expect(context.db.getTaskCompletionGate(byIssue.get(101)!.taskId)?.state).toBe('failed')
    expect(context.db.getTask(byIssue.get(102)!.taskId)!.status).toBe('pending')
    // Only this branch is paused; the independent branch keeps running.
    expect(context.db.getMiotsuObjectiveExecutionControl(bindingKey(association))?.paused).toBe(
      false
    )
    expect(advanced.dispatched.map((task) => task.issueId)).toContain(103)
  })

  it('does not transition an already-transitioned issue on a duplicate gate evaluation', async () => {
    const { context, association, objective: objectiveRecord } = await startedObjective()
    const byIssue = new Map(
      bindings(context, association.runId).map((binding) => [binding.issueId, binding])
    )
    completeObjectiveIssueTask(context, byIssue.get(101)!, result(101))
    const transitionIssue = vi.fn(async ({ issueId }: { issueId: number }) => ({
      ok: true as const,
      transition: {
        issueId,
        toStateId: 'done',
        stateId: 'done',
        stateName: 'Done',
        transitionedAt: '2026-12-02T12:05:00Z'
      }
    }))
    const executor = new MiotsuObjectiveExecutor(context.db, ports({ transitionIssue }, context.db))

    const first = await executor.advance(association, objectiveRecord)
    expect(first.passedIssues).toEqual([101])
    const second = await executor.advance(association, objectiveRecord)
    expect(second.passedIssues).toEqual([])
    expect(transitionIssue).toHaveBeenCalledTimes(1)
    expect(
      context.db.getMiotsuObjectiveIssueBinding(bindingKey(association), 101)?.transition?.stateId
    ).toBe('done')
  })
})
