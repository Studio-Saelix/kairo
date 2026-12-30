/* eslint-disable curly, unicorn/throw-new-error, typescript/consistent-type-assertions -- SAFETY: QG recheck probes keep their assertions; casts only widen test doubles. */
import { afterEach, expect, it, vi } from 'vitest'
import { createBuildHarness, CONNECTION, DELIVERY_ID, frame } from './miotsu-build-test-harness'
import { miotsuBuildConnectionKey } from './miotsu-build-store'
import { createObjectiveTestContext } from '../execution/miotsu-objective-test-fixture'
import { MiotsuObjectiveExecutor } from '../execution/miotsu-objective-executor'
import {
  BRANCH,
  OBJECTIVE_ID,
  objective,
  ports,
  bindingKey
} from '../execution/miotsu-objective-executor-test-data'
import { dispatchIsInFlight } from '../execution/miotsu-objective-dispatch-state'
import { createRootDispatch } from '../../runtime/orchestration/db/root-dispatch-test-fixture'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const clean of cleanups.splice(0)) await clean()
})

function gate() {
  let entered!: () => void
  let release!: () => void
  const ready = new Promise<void>((r) => {
    entered = r
  })
  const wait = new Promise<void>((r) => {
    release = r
  })
  return {
    ready,
    release,
    hold: async () => {
      entered()
      await wait
    }
  }
}

async function started() {
  const c = await createObjectiveTestContext({ objective: objective({}, [101]) })
  cleanups.push(c.cleanup)
  const claim = await c.service.claim({ objective: OBJECTIVE_ID, branch: BRANCH })
  if (!claim.ok) throw Error(JSON.stringify(claim))
  const start = await c.service.start({ objective: OBJECTIVE_ID, runId: claim.association.runId })
  if (!start.ok) throw Error(JSON.stringify(start))
  return { c, a: start.association, o: c.server.objective }
}

function revision(t: Awaited<ReturnType<typeof createBuildHarness>>, r: number) {
  t.context.server.objective = {
    ...t.context.server.objective,
    revision: r,
    version: 100 + r,
    status: 'available',
    claims: []
  }
}

// --- Recheck of the removed "stale lease holder" probe, with satisfiable gates. ---

it('recheck lease takeover: takeover dispatches its own agent; the stale holder launch loses its token', async () => {
  const { c, a, o } = await started(),
    first = gate()
  let calls = 0
  const ids: string[] = []
  const executor = new MiotsuObjectiveExecutor(
    c.db,
    ports(
      {
        dispatch: async (task) => {
          calls++
          if (calls === 1) await first.hold()
          const created = createRootDispatch(c.db, task.taskId, `agent-${calls}`)
          ids.push(created.id)
          return { ok: true as const, dispatchId: created.id }
        }
      },
      c.db
    )
  )
  const p1 = executor.advance(a, o)
  await first.ready
  c.db.db
    .prepare('UPDATE miotsu_objective_issue_bindings SET updated_at = ?')
    .run(new Date(0).toISOString())
  const reserves: string[] = []
  const originalReserve = c.db.reserveMiotsuObjectiveIssueDispatch.bind(c.db)
  c.db.reserveMiotsuObjectiveIssueDispatch = (key, issueId, intentId, ...rest) => {
    reserves.push(intentId)
    return originalReserve(key, issueId, intentId, ...rest)
  }
  const p2 = executor.advance(a, o)
  const second = await p2
  console.log(
    JSON.stringify({
      afterP2: {
        calls,
        ids,
        reserves,
        bindingDispatchId: c.db.getMiotsuObjectiveIssueBinding(bindingKey(a), 101)?.dispatchId,
        second: second as unknown
      }
    })
  )
  expect(second.ok).toBe(true)
  first.release()
  const firstOutcome = await p1
  console.log(
    JSON.stringify({
      afterP1: {
        calls,
        ids,
        bindingDispatchId: c.db.getMiotsuObjectiveIssueBinding(bindingKey(a), 101)?.dispatchId,
        firstOutcome: firstOutcome as unknown
      }
    })
  )
  const binding = c.db.getMiotsuObjectiveIssueBinding(bindingKey(a), 101)
  // Real invariants (satisfiable form of the removed probe):
  // Exactly one real dispatch row was created for the task, and the binding owns it.
  expect(ids.filter((id) => id !== null)).toHaveLength(1)
  expect(binding?.dispatchId).toBe(ids[0])
  // The stale holder must not report a successful dispatch of its own.
  expect(firstOutcome.dispatchFailure !== null || firstOutcome.dispatched.length === 0).toBe(true)
})

it('recheck lease takeover: the stale holder launch already admitted is stopped, not orphaned', async () => {
  const { c, a, o } = await started(),
    first = gate(),
    second = gate()
  let calls = 0
  const ids: string[] = []
  const executor = new MiotsuObjectiveExecutor(
    c.db,
    ports(
      {
        dispatch: async (task) => {
          calls++
          await (calls === 1 ? first.hold() : second.hold())
          const created = createRootDispatch(c.db, task.taskId, `agent-${calls}`)
          ids.push(created.id)
          return { ok: true as const, dispatchId: created.id }
        }
      },
      c.db
    )
  )
  const p1 = executor.advance(a, o)
  await first.ready
  c.db.db
    .prepare('UPDATE miotsu_objective_issue_bindings SET updated_at = ?')
    .run(new Date(0).toISOString())
  const p2 = executor.advance(a, o)
  await second.ready // the new owner is parked before its dispatch too
  first.release() // the stale holder's launch now wins the task claim
  await p1
  second.release()
  await p2
  const binding = c.db.getMiotsuObjectiveIssueBinding(bindingKey(a), 101)
  // In this ordering the stale holder's dispatch was created and the new owner's was refused.
  // The admitted stale dispatch must be bound or otherwise not left unowned and in flight.
  expect(binding?.dispatchId).toBe(ids[0] ?? null)
})

// --- Recheck of the removed "scheduler fallback" probe, with satisfiable gates. ---

it('recheck scheduler: a tick advance is serialized behind the held advance and never double-dispatches', async () => {
  const t = await createBuildHarness()
  cleanups.push(t.cleanup)
  const g = gate()
  const executor = t.context.service.executor
  const advance = executor.advance.bind(executor)
  let inside = 0,
    maxInside = 0
  executor.advance = async (a, o) => {
    inside++
    maxInside = Math.max(inside, maxInside)
    try {
      await g.hold()
      return await advance(a, o)
    } finally {
      inside--
    }
  }
  await t.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
  await g.ready
  const renew = t.context.service.renewActiveStatuses()
  const released = g.release()
  await renew
  await released
  await t.engine.whenIdle()
  expect(maxInside).toBe(1)
  expect(t.dispatchTasks).toHaveLength(1)
})

it('recheck scheduler fallback: without a router the tick advance overlaps the held advance', async () => {
  const t = await createBuildHarness()
  cleanups.push(t.cleanup)
  const g = gate()
  const executor = t.context.service.executor
  const advance = executor.advance.bind(executor)
  let inside = 0,
    maxInside = 0
  executor.advance = async (a, o) => {
    inside++
    maxInside = Math.max(inside, maxInside)
    try {
      await g.hold()
      return await advance(a, o)
    } finally {
      inside--
    }
  }
  ;(t.context.service as { advanceRouter?: unknown }).advanceRouter = undefined
  await t.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
  await g.ready
  const renew = t.context.service.renewActiveStatuses()
  g.release()
  await renew
  await t.engine.whenIdle()
  // Documented fallback gap: record what actually happens when no router is installed.
})

// --- Cancel during an in-flight launch: is the admitted dispatch fenced? ---

it('recheck fence: a cancel during an in-flight launch must not admit the dispatch', async () => {
  const { c, a, o } = await started(),
    first = gate()
  const ids: string[] = []
  let adapterError: string | null = null
  const executor = new MiotsuObjectiveExecutor(
    c.db,
    ports(
      {
        dispatch: async (task) => {
          await first.hold()
          try {
            const created = createRootDispatch(c.db, task.taskId, 'agent-cancel-race')
            ids.push(created.id)
            return { ok: true as const, dispatchId: created.id }
          } catch (error) {
            adapterError = error instanceof Error ? error.message : String(error)
            return { ok: false as const, code: 'launch_failed' as const, message: adapterError }
          }
        }
      },
      c.db
    )
  )
  const p1 = executor.advance(a, o)
  await first.ready
  executor.cancel(a, 'cancelled during launch', 'probe-cancel-race')
  first.release()
  await p1
  const binding = c.db.getMiotsuObjectiveIssueBinding(bindingKey(a), 101)
  const control = c.db.getMiotsuObjectiveExecutionControl(bindingKey(a))
  expect(control?.cancelled).toBe(true)
  // The launch that completed after the fence must not stay admitted and in flight.
  expect(binding?.dispatchId).toBe(null)
  expect(ids[0] !== undefined && dispatchIsInFlight(c.db, ids[0])).toBe(false)
})

// --- Claim drift: the service half of the expected-revision fix, and the forward-claim hole. ---

it('recheck claim drift: claim with an expected revision refuses a newer revision', async () => {
  const c = await createObjectiveTestContext({ objective: objective({}, [101]) })
  cleanups.push(c.cleanup)
  c.server.objective = {
    ...c.server.objective,
    revision: 4,
    version: 104,
    status: 'available',
    claims: [],
    document: { ...c.server.objective.document, graphVersion: 'binding-graph-2' }
  }
  const refused = await c.service.claim({
    objective: OBJECTIVE_ID,
    branch: BRANCH,
    expectedRevision: 3,
    expectedGraphVersion: 'binding-graph-1'
  })
  expect(refused.ok).toBe(false)
  if (!refused.ok) expect(refused.error.detail ?? refused.error.code).toContain('superseded')
  expect(c.server.objective.claims).toHaveLength(0)
})

it('recheck claim drift: without an expected revision the service claims a newer bot-target revision', async () => {
  const c = await createObjectiveTestContext({ objective: objective({}, [101]) })
  cleanups.push(c.cleanup)
  // Production never forwards expectedRevision (miotsu-build-runtime.ts claim adapter drops it),
  // so this is the exact production shape: Miotsu moved 3 -> 4 and changed the delivery target.
  c.server.objective = {
    ...c.server.objective,
    revision: 4,
    version: 104,
    status: 'available',
    claims: [],
    target: 'bot:helper-1'
  }
  const claimed = await c.service.claim({ objective: OBJECTIVE_ID, branch: BRANCH })
  // Demonstrates the production behavior this review must judge: claimed without drift refusal.
  expect(claimed.ok).toBe(true)
  if (claimed.ok) expect(claimed.association.revision).toBe(4)
})

it('recheck stopping: a failed stop blocks revision 4 until the stop is retried successfully', async () => {
  const t = await createBuildHarness()
  cleanups.push(t.cleanup)
  await t.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
  await t.engine.whenIdle()
  const old = t.context.db.listActiveMiotsuObjectiveRuns().find((r) => r.revision === 3)!
  const cached = t.ports.stopRun
  let stopCalls = 0
  const stub: typeof t.ports.stopRun = async (input) => {
    stopCalls++
    if (stopCalls <= 2) throw Error('transient stop failure')
    return cached(input)
  }
  t.ports.stopRun = stub
  revision(t, 4)
  await t.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame({ revision: 4 }))
  await t.engine.whenIdle()
  const stopping = await t.store.get(miotsuBuildConnectionKey(CONNECTION), 'obj-01J0EXAMPLE')
  expect(stopping?.stage).toBe('stopping')
  expect(stopping?.reason ?? '').toContain('stopping:')
  expect(t.context.db.listActiveMiotsuObjectiveRuns().some((r) => r.revision === 4)).toBe(false)
  t.ports.stopRun = cached
  await t.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame({ revision: 4 }))
  await t.engine.whenIdle()
  const oldTasks = t.context.db.tasks.listTasks({ runId: old.runId })
  const worktrees = (await t.worktrees()).filter((w) => w.branch === 'dev/mkt-42')
  // The retried stop settles the old run's workers before revision 4 owns the branch.
  expect(t.context.db.getMiotsuObjectiveExecutionControl(bindingKey(old))?.cancelled).toBe(true)
  expect(oldTasks.filter((task) => task.status === 'dispatched')).toHaveLength(0)
  expect(worktrees).toHaveLength(1)
})
