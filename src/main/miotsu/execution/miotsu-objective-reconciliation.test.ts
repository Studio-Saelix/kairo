import { afterEach, describe, expect, it } from 'vitest'
import { MiotsuObjectiveService } from './miotsu-objective-service'
import { reconcileMiotsuObjective } from './miotsu-objective-reconcile'
import { createObjectiveTestContext } from './miotsu-objective-test-fixture'
import { tmpdir } from 'node:os'
import { mkdtemp } from 'node:fs/promises'
import { join } from 'node:path'

let cleanup: (() => Promise<void>) | null = null
let extraCleanup: (() => Promise<void>) | null = null

afterEach(async () => {
  await cleanup?.()
  await extraCleanup?.()
  cleanup = null
  extraCleanup = null
})

describe('Miotsu objective reconciliation', () => {
  it('refuses a second consumer on the same account without leaving a Run behind', async () => {
    const first = await createObjectiveTestContext()
    cleanup = first.cleanup
    const claimed = await first.service.claim({
      objective: 'obj-01J0EXAMPLE',
      branch: 'feat/objective-endpoint'
    })
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      return
    }
    const directory = await mkdtemp(join(tmpdir(), 'kairo-miotsu-objective-competitor-'))
    const second = await createObjectiveTestContext({
      server: first.server,
      token: 'sct_second_consumer_token_value',
      dbDirectory: directory,
      executionRef: 'kairo-second-consumer-ref'
    })
    extraCleanup = second.cleanup
    const competitor = await second.service.claim({
      objective: 'obj-01J0EXAMPLE',
      branch: 'feat/objective-endpoint'
    })
    expect(competitor.ok).toBe(false)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The test reads a SQLite count row from a fixed query.
    const runs = second.db.db
      .prepare('SELECT COUNT(*) AS count FROM runs WHERE legacy = 0')
      .get() as { count: number }
    expect(runs.count).toBe(0)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The test reads a SQLite count row from a fixed query.
    const associations = second.db.db
      .prepare('SELECT COUNT(*) AS count FROM miotsu_objective_runs')
      .get() as { count: number }
    expect(associations.count).toBe(0)
  })

  it('lets only one process handle start a Run', async () => {
    const context = await createObjectiveTestContext()
    cleanup = context.cleanup
    const claimed = await context.service.claim({
      objective: 'obj-01J0EXAMPLE',
      branch: 'feat/objective-endpoint'
    })
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      return
    }
    const second = new MiotsuObjectiveService({
      store: context.store,
      db: context.db,
      apiTransport: context.server.transport,
      ownerId: 'owner-second',
      createExecutionRef: () => 'kairo-execution-ref-1',
      createKey: () => 'kairo-second-key'
    })
    const firstStart = await second.start({
      objective: 'obj-01J0EXAMPLE',
      runId: claimed.association.runId
    })
    expect(firstStart.ok).toBe(true)
    const secondStart = await context.service.start({
      objective: 'obj-01J0EXAMPLE',
      runId: claimed.association.runId
    })
    expect(secondStart.ok).toBe(false)
    if (secondStart.ok) {
      return
    }
    expect(secondStart.error.detail).toBe('execution_owner_conflict')
  })

  it('stops a competitor when another live claim holds the revision', async () => {
    const context = await createObjectiveTestContext()
    cleanup = context.cleanup
    const claimed = await context.service.claim({
      objective: 'obj-01J0EXAMPLE',
      branch: 'feat/objective-endpoint'
    })
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      return
    }
    const competitor = {
      ...context.server.objective.claims[0],
      claimId: 'clm-competitor',
      consumerId: 'token-2',
      executionRef: 'other-ref',
      state: 'started' as const
    }
    const reconciled = reconcileMiotsuObjective(claimed.association, {
      ...context.server.objective,
      claims: [competitor]
    })
    expect(reconciled.ok).toBe(false)
    if (reconciled.ok) {
      return
    }
    expect(reconciled.reason).toBe('claim_foreign')
  })

  it('stops when the claim consumer identity changes under the same execution reference', async () => {
    const context = await createObjectiveTestContext()
    cleanup = context.cleanup
    const claimed = await context.service.claim({
      objective: 'obj-01J0EXAMPLE',
      branch: 'feat/objective-endpoint'
    })
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      return
    }
    const switched = context.server.objective.claims.map((claim) => ({
      ...claim,
      consumerId: 'token-switched'
    }))
    const reconciled = reconcileMiotsuObjective(claimed.association, {
      ...context.server.objective,
      claims: switched
    })
    expect(reconciled.ok).toBe(false)
    if (reconciled.ok) {
      return
    }
    expect(reconciled.reason).toBe('claim_foreign')
  })

  it('does not resume a released claim', async () => {
    const context = await createObjectiveTestContext()
    cleanup = context.cleanup
    const claimed = await context.service.claim({
      objective: 'obj-01J0EXAMPLE',
      branch: 'feat/objective-endpoint'
    })
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      return
    }
    const reconciled = reconcileMiotsuObjective(claimed.association, {
      ...context.server.objective,
      claims: context.server.objective.claims.map((claim) => ({
        ...claim,
        state: 'released' as const,
        active: false
      }))
    })
    expect(reconciled.ok).toBe(false)
    if (reconciled.ok) {
      return
    }
    expect(reconciled.reason).toBe('claim_inactive')
  })
})
