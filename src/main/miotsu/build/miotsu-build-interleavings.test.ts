import { describe, expect, it } from 'vitest'
import { MiotsuBuildEngine } from './miotsu-build-engine'
import { miotsuBuildConnectionKey } from './miotsu-build-store'
import { CONNECTION, DELIVERY_ID, createBuildHarness, frame } from './miotsu-build-test-harness'

const OBJECTIVE_ID = 'obj-01J0EXAMPLE'
const BRANCH = 'dev/mkt-42'

function seeded(seed: number): () => number {
  let value = seed >>> 0
  return () => {
    value += 0x6d2b79f5
    let next = value
    next = Math.imul(next ^ (next >>> 15), next | 1)
    next ^= next + Math.imul(next ^ (next >>> 7), next | 61)
    return ((next ^ (next >>> 14)) >>> 0) / 4_294_967_296
  }
}

type HeldStage = 'resolveRepository' | 'claim' | 'start' | 'advance'

describe('Miotsu job interleavings', () => {
  for (let seed = 1; seed <= 8; seed += 1) {
    it(`overlaps admission, claim, start, advance, lease expiry, crash and scheduler ticks for seed ${seed}`, async () => {
      const random = seeded(seed)
      const stages: HeldStage[] = ['resolveRepository', 'claim', 'start', 'advance']
      const held = stages.filter(() => random() < 0.45)
      if (held.length === 0) {
        held.push('claim')
      }
      const test = await createBuildHarness()
      const releases: (() => void)[] = []
      let closed = false
      let firstEntered: (() => void) | null = null
      const entered = new Promise<void>((resolve) => {
        firstEntered = resolve
      })
      const waitAt = async (): Promise<void> => {
        await new Promise<void>((resolve) => {
          releases.push(resolve)
          firstEntered?.()
          firstEntered = null
        })
      }
      const releaseAll = (): void => {
        closed = true
        for (const release of releases.splice(0)) {
          release()
        }
      }
      const wrap = (stage: HeldStage): void => {
        const original = test.ports[stage]
        Object.assign(test.ports, {
          [stage]: async (...args: unknown[]) => {
            if (held.includes(stage) && !closed) {
              await waitAt()
            }
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: call the captured implementation without changing its contract.
            return (original as (...values: unknown[]) => Promise<unknown>)(...args)
          }
        })
      }
      for (const stage of ['resolveRepository', 'claim', 'start', 'advance'] as const) {
        wrap(stage)
      }

      // A crash between the durable claim and the build-state write forces a replay.
      if (seed % 5 === 0) {
        const put = test.store.putIfCurrent.bind(test.store)
        let crashed = false
        test.store.putIfCurrent = async (record) => {
          if (!crashed && record.stage === 'claimed') {
            crashed = true
            throw new Error('simulated crash before the build-state claim commit')
          }
          return put(record)
        }
      }

      const setRevision = (revision: number): void => {
        test.context.server.objective = {
          ...test.context.server.objective,
          revision,
          version: 100 + revision,
          status: 'available',
          claims: []
        }
      }
      const submitFrame = (revision: number): Promise<void> => {
        setRevision(revision)
        return test.engine.enqueueFrame(
          CONNECTION,
          DELIVERY_ID,
          frame({ revision, repository: 'acme/miotsu' })
        )
      }
      const submitCancel = (revision: number): Promise<void> =>
        test.engine.enqueueFrame(CONNECTION, DELIVERY_ID, {
          type: 'cancel',
          cursor: `cancel-${revision}`,
          objectiveId: OBJECTIVE_ID,
          revision,
          cancelledAt: '2026-12-06T09:00:00.000Z'
        })
      const schedulerTick = (): Promise<void> => test.context.service.renewActiveStatuses()
      const restart = (): MiotsuBuildEngine => {
        const engine = new MiotsuBuildEngine(test.store, test.ports, test.mailbox)
        return engine
      }

      // Phase 1: one action is held inside admission, claim, start or advance; every other input
      // arrives while it is in flight, with no whenIdle between them.
      const initial = submitFrame(1)
      await Promise.race([entered, initial])
      const first = 2
      const last = 3
      const overlap: Promise<unknown>[] = [
        submitFrame(first),
        submitCancel(first),
        submitFrame(last),
        submitCancel(last),
        schedulerTick(),
        schedulerTick()
      ]
      const restarted = seed % 3 === 0 ? restart() : null
      if (restarted !== null) {
        overlap.push(Promise.resolve().then(() => restarted.resume(CONNECTION, DELIVERY_ID)))
      } else {
        test.engine.resume(CONNECTION, DELIVERY_ID)
      }
      releaseAll()
      await Promise.allSettled([initial, ...overlap])
      await test.engine.whenIdle()
      await restarted?.whenIdle()

      // Phase 2: expire the live launch lease, then race a newer revision, a scheduler advance
      // and a restart against the Run that still holds the branch.
      const started = test.context.db
        .listActiveMiotsuObjectiveRuns()
        .find((run) => run.objectiveId === OBJECTIVE_ID && run.started)
      if (started !== undefined) {
        test.context.db.db
          .prepare(
            'UPDATE miotsu_objective_issue_bindings SET updated_at = ? WHERE objective_id = ? AND revision = ?'
          )
          .run(new Date(0).toISOString(), OBJECTIVE_ID, started.revision)
        const next = started.revision + 1
        closed = false
        const second = restart()
        const renewed = submitFrame(next)
        const advance = schedulerTick()
        const resumed = Promise.resolve().then(() => second.resume(CONNECTION, DELIVERY_ID))
        releaseAll()
        await Promise.allSettled([renewed, advance, resumed])
        await test.engine.whenIdle()
        await second.whenIdle()
      }

      const worktrees = (await test.worktrees()).filter((tree) => tree.branch === BRANCH)
      expect(worktrees.length).toBeLessThanOrEqual(1)
      const runs = test.context.db
        .listActiveMiotsuObjectiveRuns()
        .filter((run) => run.objectiveId === OBJECTIVE_ID)
      const perRevision = new Map<number, number>()
      for (const run of runs) {
        perRevision.set(run.revision, (perRevision.get(run.revision) ?? 0) + 1)
        const dispatched = test.context.db.tasks
          .listTasks({ runId: run.runId })
          .filter((task) => task.status === 'dispatched')
        expect(new Set(dispatched.map((task) => task.id)).size).toBe(dispatched.length)
      }
      for (const count of perRevision.values()) {
        expect(count).toBeLessThanOrEqual(1)
      }
      const record = await test.store.get(miotsuBuildConnectionKey(CONNECTION), OBJECTIVE_ID)
      if (record !== null) {
        expect(['started', 'blocked', 'cancelled', 'done']).toContain(record.stage)
      }
      await test.cleanup()
    })
  }
})
