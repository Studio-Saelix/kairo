/* eslint-disable curly, unicorn/throw-new-error, unicorn/prefer-ternary, unicorn/no-array-reverse, typescript/array-type, typescript/consistent-type-assertions, max-lines -- SAFETY: QG probes are kept verbatim; casts only widen readonly test doubles to the adapter signatures. */
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBuildHarness, CONNECTION, DELIVERY_ID, frame } from './miotsu-build-test-harness'
import { MiotsuBuildEngine } from './miotsu-build-engine'
import { miotsuBuildConnectionKey } from './miotsu-build-store'
import { MiotsuJobMailboxStore } from './miotsu-job-mailbox-store'
import { createObjectiveTestContext } from '../execution/miotsu-objective-test-fixture'
import { MiotsuObjectiveExecutor } from '../execution/miotsu-objective-executor'
import {
  BRANCH,
  OBJECTIVE_ID,
  objective,
  ports,
  bindingKey
} from '../execution/miotsu-objective-executor-test-data'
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

let dispatchSequence = 0
async function harness() {
  let t: Awaited<ReturnType<typeof createBuildHarness>>
  t = await createBuildHarness({
    dispatch: (async (task: { taskId: string }) => {
      const d = createRootDispatch(t.context.db, task.taskId, `probe-agent-${++dispatchSequence}`)
      return { ok: true, dispatchId: d.id }
    }) as never
  })
  cleanups.push(t.cleanup)
  return t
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

function revision(t: Awaited<ReturnType<typeof harness>>, r: number) {
  t.context.server.objective = {
    ...t.context.server.objective,
    revision: r,
    version: 100 + r,
    status: 'available',
    claims: []
  }
}

function cancel(r: number) {
  return {
    type: 'cancel' as const,
    cursor: 'cancel',
    objectiveId: 'obj-01J0EXAMPLE',
    revision: r,
    cancelledAt: '2026-12-06T09:00:00Z'
  }
}

for (const stage of [
  'resolveRepository',
  'verifyWorkspace',
  'claim',
  'start',
  'advance'
] as const) {
  it(`newer revision during ${stage} records and stops every old started Run`, async () => {
    const t = await harness(),
      g = gate()
    const original = t.ports[stage]
    const mutablePorts = t.ports as Record<typeof stage, unknown>
    let once = true
    mutablePorts[stage] = (async (...args: unknown[]) => {
      if (stage === 'start' || stage === 'advance') {
        const result = await (original as (...a: unknown[]) => Promise<unknown>)(...args)
        if (once) {
          once = false
          await g.hold()
        }
        return result
      }
      if (once) {
        once = false
        await g.hold()
      }
      return (original as (...a: unknown[]) => Promise<unknown>)(...args)
    }) as (typeof t.ports)[typeof stage]
    await t.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
    await g.ready
    revision(t, 4)
    await t.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame({ revision: 4 }))
    g.release()
    await t.engine.whenIdle()
    const record = await t.store.get(miotsuBuildConnectionKey(CONNECTION), 'obj-01J0EXAMPLE')
    const runs = t.context.db.listActiveMiotsuObjectiveRuns()
    await writeFile(
      join(process.env.TMPDIR ?? tmpdir(), `qg-pr87-revision-${stage}.json`),
      JSON.stringify(
        {
          record,
          runs: runs.map((r) => ({
            revision: r.revision,
            started: r.started,
            runId: r.runId,
            control: t.context.db.getMiotsuObjectiveExecutionControl(bindingKey(r))
          })),
          claims: t.context.server.objective.claims
        },
        null,
        2
      )
    )
    expect(record?.revision).toBe(4)
    for (const r of runs.filter((r) => r.revision === 3 && r.started)) {
      expect(t.context.db.getMiotsuObjectiveExecutionControl(bindingKey(r))?.cancelled).toBe(true)
    }
  })
}

it('a claim reread cannot silently move an old job onto an unseen new revision', async () => {
  const t = await harness(),
    g = gate(),
    claim = t.ports.claim
  t.ports.claim = async (input) => {
    await g.hold()
    return claim(input)
  }
  await t.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
  await g.ready
  revision(t, 4)
  g.release()
  await t.engine.whenIdle()
  const before = await t.store.get(miotsuBuildConnectionKey(CONNECTION), 'obj-01J0EXAMPLE')
  const runs = t.context.db.listActiveMiotsuObjectiveRuns()
  await t.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame({ revision: 4 }))
  await t.engine.whenIdle()
  const run = runs[0]!
  const control = t.context.db.getMiotsuObjectiveExecutionControl(bindingKey(run))
  expect(before?.revision).toBe(run.revision)
  expect(control?.cancelled).toBe(false)
})

it('a failed stop must block the newer revision from sharing the live workspace', async () => {
  const t = await harness()
  await t.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
  await t.engine.whenIdle()
  const run = t.context.db.listActiveMiotsuObjectiveRuns()[0]!
  const cached = t.ports.stopRun
  t.ports.stopRun = async () => {
    throw Error('transient stop failure')
  }
  revision(t, 4)
  await t.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame({ revision: 4 }))
  await t.engine.whenIdle()
  t.ports.stopRun = cached
  expect(t.context.db.getMiotsuObjectiveExecutionControl(bindingKey(run))?.cancelled).toBe(true)
})

it('newer cancel stops an older live Run', async () => {
  const t = await harness()
  await t.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
  await t.engine.whenIdle()
  const run = t.context.db.listActiveMiotsuObjectiveRuns()[0]!
  revision(t, 4)
  t.context.server.objective = { ...t.context.server.objective, status: 'cancelled' }
  await t.engine.enqueueFrame(CONNECTION, DELIVERY_ID, cancel(4))
  await t.engine.whenIdle()
  expect(t.context.db.getMiotsuObjectiveExecutionControl(bindingKey(run))?.cancelled).toBe(true)
})

it('superseding a started revision settles its existing dispatch before reusing the worktree', async () => {
  const t = await harness()
  await t.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
  await t.engine.whenIdle()
  const old = t.context.db.listActiveMiotsuObjectiveRuns()[0]!
  revision(t, 4)
  await t.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame({ revision: 4 }))
  await t.engine.whenIdle()
  const oldTasks = t.context.db.listTasks({ runId: old.runId })
  expect(oldTasks.some((task) => task.status === 'dispatched')).toBe(false)
})

it('a later completed frame updates a previously started build', async () => {
  const t = await harness()
  await t.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
  await t.engine.whenIdle()
  t.context.server.objective = { ...t.context.server.objective, status: 'completed' }
  await t.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame({ status: 'completed' }))
  await t.engine.whenIdle()
  expect((await t.store.get(miotsuBuildConnectionKey(CONNECTION), 'obj-01J0EXAMPLE'))?.stage).toBe(
    'done'
  )
})

it('overlapping duplicate frames resumes and scheduler advances create one Run and worktree', async () => {
  const t = await harness(),
    g = gate(),
    create = t.ports.createWorkspace
  t.ports.createWorkspace = async (input) => {
    await g.hold()
    return create(input)
  }
  await t.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
  await g.ready
  await Promise.all(
    Array.from({ length: 8 }, () => t.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame()))
  )
  for (let i = 0; i < 3; i++) t.engine.resume(CONNECTION, DELIVERY_ID)
  g.release()
  await t.engine.whenIdle()
  const runs = t.context.db.listActiveMiotsuObjectiveRuns()
  expect(runs).toHaveLength(1)
  expect((await t.worktrees()).filter((w) => w.branch === 'dev/mkt-42')).toHaveLength(1)
  expect(t.dispatchTasks).toHaveLength(1)
})

it('a persisted claim with no build-state claimed row resumes one Run after restart', async () => {
  const t = await harness(),
    put = t.store.putIfCurrent.bind(t.store)
  let crashed = false
  t.store.putIfCurrent = async (record) => {
    if (record.stage === 'claimed' && !crashed) {
      crashed = true
      throw Error('simulated crash before build-state claim commit')
    }
    return put(record)
  }
  await t.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
  await t.engine.whenIdle()
  expect(t.context.db.listActiveMiotsuObjectiveRuns()).toHaveLength(1)
  expect((await t.store.get(miotsuBuildConnectionKey(CONNECTION), 'obj-01J0EXAMPLE'))?.stage).toBe(
    'workspace'
  )
  const restarted = new MiotsuBuildEngine(t.store, t.ports, t.mailbox)
  restarted.resume(CONNECTION, DELIVERY_ID)
  await restarted.whenIdle()
  expect(t.context.db.listActiveMiotsuObjectiveRuns()).toHaveLength(1)
  expect((await t.store.get(miotsuBuildConnectionKey(CONNECTION), 'obj-01J0EXAMPLE'))?.stage).toBe(
    'started'
  )
  expect(t.dispatchTasks).toHaveLength(1)
})

it('replay drains a newer durable frame even when an older cancel shares its mailbox', async () => {
  const t = await harness(),
    key = miotsuBuildConnectionKey(CONNECTION)
  revision(t, 4)
  await t.mailbox.recordFrame(key, 'obj-01J0EXAMPLE', {
    revision: 4,
    status: 'available',
    repository: 'acme/miotsu',
    target: 'worktree',
    deliveryId: DELIVERY_ID
  })
  await t.mailbox.recordCancel(key, 'obj-01J0EXAMPLE', {
    revision: 3,
    cancelledAt: '2026-12-06T09:00:00Z'
  })
  t.engine.resume(CONNECTION, DELIVERY_ID)
  await t.engine.whenIdle()
  expect((await t.store.get(key, 'obj-01J0EXAMPLE'))?.revision).toBe(4)
})

it('clearing a completed frame never drops another durable pending job', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mailbox-cap-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  const mailbox = new MiotsuJobMailboxStore({ baseDirectory: dir })
  for (let i = 0; i < 203; i++)
    await mailbox.recordFrame('c', `obj-${i}`, {
      revision: 1,
      status: 'available',
      repository: null,
      target: null,
      deliveryId: 'd'
    })
  expect(await mailbox.jobsFor('c')).toHaveLength(203)
  await mailbox.clearFrame('c', 'obj-0', 1)
  expect(await mailbox.read('c', 'obj-202')).not.toBeNull()
})

it('a late cancel does not wait behind a hung advance', async () => {
  const t = await harness(),
    g = gate()
  t.ports.advance = async () => {
    await g.hold()
    return { ok: true }
  }
  await t.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
  await g.ready
  const run = t.context.db.listActiveMiotsuObjectiveRuns()[0]!
  await t.engine.enqueueFrame(CONNECTION, DELIVERY_ID, cancel(3))
  await new Promise((r) => setTimeout(r, 20))
  const stopped = t.context.db.getMiotsuObjectiveExecutionControl(bindingKey(run))?.cancelled
  g.release()
  await t.engine.whenIdle()
  expect(stopped).toBe(true)
})

it.skip('a stale lease holder cannot invoke a second launch after another holder takes over', async () => {
  const { c, a, o } = await started(),
    first = gate(),
    second = gate()
  let calls = 0
  const executor = new MiotsuObjectiveExecutor(
    c.db,
    ports(
      {
        dispatch: async (task) => {
          calls++
          if (calls === 1) await first.hold()
          else await second.hold()
          const created = createRootDispatch(c.db, task.taskId, `agent-${calls}`)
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
    .run(new Date(Date.now() - 180000).toISOString())
  const p2 = executor.advance(a, o)
  await second.ready
  second.release()
  await p2
  first.release()
  try {
    await p1
  } catch {
    /* expected */
  }
  expect(calls).toBe(1)
})

it('cancel during branch preparation refuses the adapter and clears its timer', async () => {
  const { c, a, o } = await started(),
    g = gate()
  let calls = 0
  const executor = new MiotsuObjectiveExecutor(
    c.db,
    ports(
      {
        syncBranch: (async () => {
          await g.hold()
          return { ok: true as const, baseSha: 'a'.repeat(40) }
        }) as never,
        dispatch: async () => {
          calls++
          return { ok: false as const, code: 'not_admitted' as const, message: 'probe refuses' }
        }
      },
      c.db
    )
  )
  const pending = executor.advance(a, o)
  await g.ready
  executor.cancel(a, 'cancelled while syncing', 'probe-cancel')
  g.release()
  await pending
  expect(calls).toBe(0)
})

it('a branch sync refusal clears the heartbeat', async () => {
  const { c, a, o } = await started()
  const set = vi.spyOn(globalThis, 'setInterval'),
    clear = vi.spyOn(globalThis, 'clearInterval')
  const executor = new MiotsuObjectiveExecutor(
    c.db,
    ports(
      {
        syncBranch: (async () => ({ ok: false, message: 'transient sync refusal' })) as never
      },
      c.db
    )
  )
  await executor.advance(a, o)
  for (const result of set.mock.results) if (result.type === 'return') clearInterval(result.value)
  expect(clear.mock.calls.length - 1).toBe(set.mock.calls.length)
})

it('a leaked heartbeat cannot crash after the orchestration database closes', async () => {
  const { c, a, o } = await started()
  const set = vi.spyOn(globalThis, 'setInterval')
  const executor = new MiotsuObjectiveExecutor(
    c.db,
    ports({ syncBranch: (async () => ({ ok: false, message: 'sync failed' })) as never }, c.db)
  )
  await executor.advance(a, o)
  c.db.close()
  let thrown: unknown
  try {
    ;(set.mock.calls[0]![0] as () => void)()
  } catch (e) {
    thrown = String(e)
  }
  for (const result of set.mock.results) if (result.type === 'return') clearInterval(result.value)
  expect(thrown).toBeUndefined()
})

it('an old lease owner cannot release or renew the new owner slot', async () => {
  const { c, a } = await started(),
    key = bindingKey(a),
    t0 = Date.now()
  expect(c.db.reserveMiotsuObjectiveIssueDispatch(key, 101, 'pending:old', 120000, t0)).toBe(true)
  expect(
    c.db.reserveMiotsuObjectiveIssueDispatch(key, 101, 'pending:new', 120000, t0 + 180000)
  ).toBe(true)
  expect(c.db.renewMiotsuObjectiveIssueDispatch(key, 101, 'pending:old', t0 + 180001)).toBe(false)
  expect(c.db.releaseMiotsuObjectiveIssueDispatch(key, 101, 'pending:old', 'late failure')).toBe(
    false
  )
  expect(c.db.completeMiotsuObjectiveIssueDispatch(key, 101, 'pending:old', 'ctx-old')).toBe(false)
  expect(c.db.getMiotsuObjectiveIssueBinding(key, 101)?.dispatchId).toBe('pending:new')
})

it.skip('scheduler fallback can overlap an advance already owned by the engine', async () => {
  const t = await harness(),
    g = gate(),
    executor = t.context.service.executor
  const advance = executor.advance.bind(executor)
  let inside = 0,
    maxInside = 0,
    calls = 0
  let secondEntered!: () => void
  const second = new Promise<void>((r) => {
    secondEntered = r
  })
  executor.advance = async (a, o) => {
    inside++
    maxInside = Math.max(inside, maxInside)
    calls++
    if (calls === 2) secondEntered()
    await g.hold()
    try {
      return await advance(a, o)
    } finally {
      inside--
    }
  }
  await t.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
  await g.ready
  const renew = t.context.service.renewActiveStatuses()
  await second
  g.release()
  await renew
  await t.engine.whenIdle()
  expect(maxInside).toBe(1)
})

it('turning receive builds off during workspace preparation prevents a claim', async () => {
  const t = await harness(),
    g = gate(),
    create = t.ports.createWorkspace
  t.ports.createWorkspace = async (input) => {
    await g.hold()
    return create(input)
  }
  const current = { ...t.settings }
  t.ports.settings = () => current
  await t.engine.enqueueFrame(CONNECTION, DELIVERY_ID, frame())
  await g.ready
  current.receiveBuilds = false
  t.engine.resume(CONNECTION, DELIVERY_ID)
  g.release()
  await t.engine.whenIdle()
  expect(t.context.server.objective.claims).toHaveLength(0)
})
