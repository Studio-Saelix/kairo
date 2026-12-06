import { describe, expect, it } from 'vitest'
import type { MiotsuJobMailboxStore } from './miotsu-job-mailbox-store'
import type { MiotsuBuildStore } from './miotsu-build-store'
import { miotsuBuildConnectionKey } from './miotsu-build-store'
import { CONNECTION, DELIVERY_ID, createBuildHarness, frame } from './miotsu-build-test-harness'

const OBJECTIVE_ID = 'obj-01J0EXAMPLE'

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

describe('Miotsu job interleavings', () => {
  for (let seed = 1; seed <= 8; seed += 1) {
    it(`keeps the invariants for seed ${seed}`, async () => {
      const random = seeded(seed)
      let entered: () => void = () => undefined
      let release: () => void = () => undefined
      const ready = new Promise<void>((resolve) => {
        entered = resolve
      })
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      let firstCreate = true
      let captured: { store: MiotsuBuildStore; mailbox: MiotsuJobMailboxStore } | null = null
      const claims: { held: number | undefined; latest: number }[] = []
      const test = await createBuildHarness({
        beforeCreateWorkspace: async () => {
          if (!firstCreate) {
            return
          }
          firstCreate = false
          entered()
          await gate
        },
        onClaim: async () => {
          const store = captured?.store
          const engine = test.engine
          const record =
            store === null || store === undefined
              ? undefined
              : await store.get(miotsuBuildConnectionKey(CONNECTION), OBJECTIVE_ID)
          claims.push({
            held: record?.revision,
            latest: engine.latestRevision(CONNECTION, OBJECTIVE_ID)
          })
        }
      })
      captured = test
      const setRevision = (revision: number): void => {
        test.context.server.objective = {
          ...test.context.server.objective,
          revision,
          version: revision,
          status: 'available',
          claims: []
        }
      }
      const submitFrame = async (revision: number): Promise<void> => {
        setRevision(revision)
        await test.engine.enqueueFrame(
          CONNECTION,
          DELIVERY_ID,
          frame({ revision, repository: 'acme/miotsu' })
        )
      }
      const submitCancel = async (revision: number): Promise<void> => {
        await test.engine.enqueueFrame(CONNECTION, DELIVERY_ID, {
          type: 'cancel',
          cursor: `cancel-${revision}`,
          objectiveId: OBJECTIVE_ID,
          revision,
          cancelledAt: '2026-12-06T09:00:00.000Z'
        })
      }
      const submitAdvance = (): void => {
        const run = test.context.db.getLatestMiotsuObjectiveRun(
          CONNECTION.installationId,
          CONNECTION.apiOrigin,
          CONNECTION.account,
          OBJECTIVE_ID
        )
        if (run !== null) {
          test.engine.submitAdvance(CONNECTION, OBJECTIVE_ID, run.revision, run.runId)
        }
      }
      await submitFrame(1)
      await ready
      const early = random()
      if (early < 0.4) {
        await submitFrame(2)
      } else if (early < 0.7) {
        await submitCancel(1)
      } else {
        submitAdvance()
      }
      release()
      await test.engine.whenIdle()

      for (let step = 0; step < 4; step += 1) {
        const choice = random()
        if (choice < 0.4) {
          const r = 1 + Math.floor(random() * 3)
          await submitFrame(r)
        } else if (choice < 0.6) {
          const r = 1 + Math.floor(random() * 3)
          await submitCancel(r)
        } else if (choice < 0.8) {
          submitAdvance()
        } else {
          test.engine.resume(CONNECTION, DELIVERY_ID)
        }
        await test.engine.whenIdle()
      }

      const worktrees = await test.worktrees()
      expect(worktrees.filter((tree) => tree.branch === 'dev/mkt-42')).toHaveLength(
        worktrees.some((tree) => tree.branch === 'dev/mkt-42') ? 1 : 0
      )
      for (const claim of claims) {
        expect(claim.held).toBe(claim.latest)
      }
      const runs = test.context.db
        .listActiveMiotsuObjectiveRuns()
        .filter((run) => run.objectiveId === OBJECTIVE_ID)
      const perRevision = new Map<number, number>()
      for (const run of runs) {
        perRevision.set(run.revision, (perRevision.get(run.revision) ?? 0) + 1)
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
