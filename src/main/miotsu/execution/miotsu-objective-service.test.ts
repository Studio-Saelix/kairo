import { afterEach, describe, expect, it } from 'vitest'
import { MiotsuObjectiveService } from './miotsu-objective-service'
import { reconcileMiotsuObjective } from './miotsu-objective-reconcile'
import {
  createObjectiveTestContext,
  objectiveFixture,
  type FakeObjectiveServer
} from './miotsu-objective-test-fixture'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { join } from 'node:path'
import type { MiotsuObjectiveRunResult } from '../../../shared/miotsu/miotsu-objective-types'

let cleanup: (() => Promise<void>) | null = null

afterEach(async () => {
  await cleanup?.()
  cleanup = null
})

function result(overrides: Partial<MiotsuObjectiveRunResult> = {}): MiotsuObjectiveRunResult {
  return {
    issueId: 42,
    identifier: 'MKT-42',
    issueKind: 'code',
    repository: 'acme/miotsu',
    branch: 'feat/objective-endpoint',
    prRefs: [{ url: 'https://code.example.test/acme/miotsu/pull/17', number: 17 }],
    implementationSha: '8f14e45fceea167a5a36dedd4bea2543f3f3f3f3',
    mergeDisposition: 'not_authorized',
    mergeReason: 'The objective does not authorize a merge.',
    criteria: [{ criterion: 'The endpoint returns the objective document', verified: true }],
    tests: [{ name: 'unit', status: 'passed' }],
    ciRefs: [],
    review: { outcome: 'approved' },
    limitations: [],
    completedAt: '2026-12-02T12:00:00Z',
    outcome: 'completed',
    ...overrides
  }
}

function postRequests(server: FakeObjectiveServer, suffix: string) {
  return server.requests.filter(
    (request) => request.method === 'POST' && request.url.endsWith(suffix)
  )
}

describe('Miotsu objective intake and lifecycle', () => {
  it('claims, starts, then reports status with the exact claim tuple', async () => {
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
    const claimRequest = postRequests(context.server, '/claims').at(-1)
    expect(claimRequest?.body).toMatchObject({
      executionRef: claimed.association.executionRef,
      branch: 'feat/objective-endpoint',
      executionTarget: 'interactive'
    })
    expect(claimRequest?.headers['if-match']).toBe('"3"')
    expect(claimRequest?.headers['idempotency-key']).toBe(claimed.association.claimKey)

    const started = await context.service.start({ objective: 'obj-01J0EXAMPLE' })
    expect(started.ok).toBe(true)
    if (!started.ok) {
      return
    }
    const startRequest = postRequests(context.server, '/start').at(-1)
    expect(startRequest?.body).toEqual({
      revision: 3,
      graphVersion: claimed.association.graphVersion,
      executionRef: claimed.association.executionRef
    })
    expect(startRequest?.headers['if-match']).toBe('"4"')

    const status = await context.service.status({
      objective: 'obj-01J0EXAMPLE',
      state: 'blocked',
      message: 'Waiting on review.'
    })
    expect(status.ok).toBe(true)
    if (!status.ok) {
      return
    }
    const statusRequest = postRequests(context.server, '/status').at(-1)
    expect(statusRequest?.body).toEqual({
      revision: 3,
      graphVersion: claimed.association.graphVersion,
      executionRef: claimed.association.executionRef,
      state: 'blocked',
      message: 'Waiting on review.'
    })
    expect(status.association.runId).toBe(claimed.association.runId)
  })

  it('does not start from a replayed claim response when the fresh read has no live claim', async () => {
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
    context.server.objective = {
      ...context.server.objective,
      status: 'available',
      claims: []
    }
    const started = await context.service.start({ objective: 'obj-01J0EXAMPLE' })
    expect(started.ok).toBe(false)
    if (started.ok) {
      return
    }
    expect(started.error.code).toBe('objective_state')
    expect(postRequests(context.server, '/start')).toHaveLength(0)
  })

  it('adopts the same claim and Run after a restart between claim and start', async () => {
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
    context.db.close()

    const reopenedDb = new OrchestrationDb(join(context.directory, 'orchestration.db'))
    const reopened = new MiotsuObjectiveService({
      store: context.store,
      db: reopenedDb,
      apiTransport: context.server.transport,
      createExecutionRef: () => 'kairo-a-different-ref',
      createKey: () => 'kairo-a-different-key'
    })
    const reclaimed = await reopened.claim({
      objective: 'obj-01J0EXAMPLE',
      branch: 'feat/objective-endpoint'
    })
    expect(reclaimed.ok).toBe(true)
    if (!reclaimed.ok) {
      return
    }
    expect(reclaimed.association.runId).toBe(claimed.association.runId)
    expect(reclaimed.association.executionRef).toBe(claimed.association.executionRef)
    expect(reclaimed.claimId).toBe(claimed.claimId)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The test reads a SQLite count row from a fixed query.
    const runs = reopenedDb.db
      .prepare('SELECT COUNT(*) AS count FROM runs WHERE legacy = 0')
      .get() as {
      count: number
    }
    expect(runs.count).toBe(1)
    const started = await reopened.start({ objective: 'obj-01J0EXAMPLE' })
    expect(started.ok).toBe(true)
    reopenedDb.close()
  })

  it('resumes an expired claim with the same execution reference', async () => {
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
    context.server.objective = {
      ...context.server.objective,
      status: 'stale',
      claims: context.server.objective.claims.map((claim) => ({
        ...claim,
        state: 'stale' as const,
        active: false
      }))
    }
    const started = await context.service.start({ objective: 'obj-01J0EXAMPLE' })
    expect(started.ok).toBe(true)
    if (!started.ok) {
      return
    }
    expect(started.resumed).toBe(true)
    expect(started.association.runId).toBe(claimed.association.runId)
    const startRequest = postRequests(context.server, '/start').at(-1)
    expect(startRequest?.body).toMatchObject({
      revision: 3,
      executionRef: claimed.association.executionRef
    })
  })

  it('re-claims a released revision under a fresh claim key', async () => {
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
    context.server.objective = {
      ...context.server.objective,
      status: 'available',
      claims: context.server.objective.claims.map((claim) => ({
        ...claim,
        state: 'released' as const,
        active: false
      }))
    }
    const reclaimed = await context.service.claim({
      objective: 'obj-01J0EXAMPLE',
      branch: 'feat/objective-endpoint'
    })
    expect(reclaimed.ok).toBe(true)
    if (!reclaimed.ok) {
      return
    }
    const requests = postRequests(context.server, '/claims')
    expect(requests.at(-1)?.headers['idempotency-key']).not.toBe(claimed.association.claimKey)
    expect(reclaimed.association.claimKey).not.toBe(claimed.association.claimKey)
  })

  it('stops all writes when the objective revision advances', async () => {
    const context = await createObjectiveTestContext()
    cleanup = context.cleanup
    const claimed = await context.service.claim({
      objective: 'obj-01J0EXAMPLE',
      branch: 'feat/objective-endpoint'
    })
    expect(claimed.ok).toBe(true)
    const started = await context.service.start({ objective: 'obj-01J0EXAMPLE' })
    expect(started.ok).toBe(true)
    const before = postRequests(context.server, '/status').length
    context.server.objective = {
      ...context.server.objective,
      revision: 4,
      document: { schemaVersion: 1, graphVersion: 'graph-2' }
    }
    const status = await context.service.status({
      objective: 'obj-01J0EXAMPLE',
      state: 'executing'
    })
    expect(status.ok).toBe(false)
    if (status.ok) {
      return
    }
    expect(status.error.detail).toBe('revision_superseded')
    expect(postRequests(context.server, '/status')).toHaveLength(before)
    const association = context.db.getLatestMiotsuObjectiveRun(
      '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
      'obj-01J0EXAMPLE'
    )
    expect(association?.connectionState).toBe('retired')
  })

  it('stops on the principal cancel and never writes again', async () => {
    const context = await createObjectiveTestContext()
    cleanup = context.cleanup
    expect(
      (
        await context.service.claim({
          objective: 'obj-01J0EXAMPLE',
          branch: 'feat/objective-endpoint'
        })
      ).ok
    ).toBe(true)
    expect((await context.service.start({ objective: 'obj-01J0EXAMPLE' })).ok).toBe(true)
    const before = postRequests(context.server, '/status').length
    context.server.objective = {
      ...context.server.objective,
      status: 'cancelled',
      claims: context.server.objective.claims.map((claim) => ({
        ...claim,
        state: 'cancelled' as const,
        active: false
      }))
    }
    const status = await context.service.status({
      objective: 'obj-01J0EXAMPLE',
      state: 'executing'
    })
    expect(status.ok).toBe(false)
    if (status.ok) {
      return
    }
    expect(status.error.detail).toBe('cancelled')
    expect(postRequests(context.server, '/status')).toHaveLength(before)
  })

  it('reuses the same receipt id and never appends twice for one result', async () => {
    const context = await createObjectiveTestContext()
    cleanup = context.cleanup
    expect(
      (
        await context.service.claim({
          objective: 'obj-01J0EXAMPLE',
          branch: 'feat/objective-endpoint'
        })
      ).ok
    ).toBe(true)
    expect((await context.service.start({ objective: 'obj-01J0EXAMPLE' })).ok).toBe(true)
    const first = await context.service.evidence({
      objective: 'obj-01J0EXAMPLE',
      result: result()
    })
    expect(first.ok).toBe(true)
    if (!first.ok) {
      return
    }
    const second = await context.service.evidence({
      objective: 'obj-01J0EXAMPLE',
      result: result()
    })
    expect(second.ok).toBe(true)
    if (!second.ok) {
      return
    }
    expect(second.receipt.receiptId).toBe(first.receipt.receiptId)
    expect(second.replayed).toBe(true)
    expect(context.server.receipts.size).toBe(1)
  })

  it('refuses a scope narrowing instead of widening or downgrading it', async () => {
    const objective = objectiveFixture({
      policy: {
        repositoryScope: 'single',
        allowAdditionalRepositories: false,
        maxConcurrentIssues: 2,
        maxFilesChanged: 10_000
      }
    })
    const context = await createObjectiveTestContext({ objective })
    cleanup = context.cleanup
    const claimed = await context.service.claim({
      objective: 'obj-01J0EXAMPLE',
      branch: 'feat/objective-endpoint'
    })
    expect(claimed.ok).toBe(false)
    if (claimed.ok) {
      return
    }
    expect(claimed.error.code).toBe('objective_refused')
    expect(claimed.error.detail).toBe('limit_unsupported')
    expect(postRequests(context.server, '/claims')).toHaveLength(0)
  })

  it('disables delegation when a required capability is absent', async () => {
    const context = await createObjectiveTestContext({
      capabilities: ['tokens.revoke', 'projects.read', 'objectives.delegate'],
      profiles: [{ id: 'execution', version: '1' }]
    })
    cleanup = context.cleanup
    const claimed = await context.service.claim({
      objective: 'obj-01J0EXAMPLE',
      branch: 'feat/objective-endpoint'
    })
    expect(claimed.ok).toBe(false)
    if (claimed.ok) {
      return
    }
    expect(claimed.error.code).toBe('execution_unavailable')
    expect(claimed.error.detail).toBe('missing_capability:objectives.claim')
    expect(context.server.requests).toHaveLength(0)
  })

  it('surfaces a disconnected Miotsu and keeps the association consistent', async () => {
    const context = await createObjectiveTestContext()
    cleanup = context.cleanup
    expect(
      (
        await context.service.claim({
          objective: 'obj-01J0EXAMPLE',
          branch: 'feat/objective-endpoint'
        })
      ).ok
    ).toBe(true)
    expect((await context.service.start({ objective: 'obj-01J0EXAMPLE' })).ok).toBe(true)
    context.server.failNetwork = true
    const status = await context.service.status({
      objective: 'obj-01J0EXAMPLE',
      state: 'executing'
    })
    expect(status.ok).toBe(false)
    if (status.ok) {
      return
    }
    expect(status.error.code).toBe('transport')
    const association = context.db.getLatestMiotsuObjectiveRun(
      '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
      'obj-01J0EXAMPLE'
    )
    expect(association?.connectionState).toBe('unreachable')
    expect(association?.lastError).toContain('could not reach')
  })
})

describe('Miotsu objective reconciliation', () => {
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
