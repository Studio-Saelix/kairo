import { afterEach, describe, expect, it } from 'vitest'
import { MiotsuObjectiveService } from './miotsu-objective-service'
import {
  createObjectiveTestContext,
  objectiveFixture,
  type FakeObjectiveServer
} from './miotsu-objective-test-fixture'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { join } from 'node:path'
import type { MiotsuObjectiveRunResult } from '../../../shared/miotsu/miotsu-objective-types'
import { observedFromResult } from './miotsu-objective-observed-evidence.test-fixture'

let cleanup: (() => Promise<void>) | null = null
let extraCleanup: (() => Promise<void>) | null = null

afterEach(async () => {
  await cleanup?.()
  await extraCleanup?.()
  cleanup = null
  extraCleanup = null
})

function result(overrides: Partial<MiotsuObjectiveRunResult> = {}): MiotsuObjectiveRunResult {
  return {
    issueId: 42,
    identifier: 'MKT-42',
    issueKind: 'code',
    repository: 'acme/miotsu',
    branch: 'feat/objective-endpoint',
    changedFiles: ['src/main/app.ts'],
    prRefs: [
      {
        url: 'https://code.example.test/acme/miotsu/pull/17',
        number: 17,
        headSha: '8f14e45fceea167a5a36dedd4bea2543f3f3f3f3'
      }
    ],
    implementationSha: '8f14e45fceea167a5a36dedd4bea2543f3f3f3f3',
    mergeDisposition: 'not_authorized',
    mergeReason: 'The objective does not authorize a merge.',
    criteria: [
      { criterion: 'The endpoint returns the objective document', verified: true },
      { criterion: 'Tests pass', verified: true }
    ],
    tests: [{ name: 'unit', status: 'passed' }],
    checks: [],
    ciRefs: [],
    review: { outcome: 'approved', ref: 'https://code.example.test/acme/miotsu/pull/17#review' },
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

function seedTaskEvidence(
  context: Awaited<ReturnType<typeof createObjectiveTestContext>>,
  runId: string,
  result: MiotsuObjectiveRunResult
): string {
  const association = context.db.getMiotsuObjectiveRunByRunId(runId)
  const binding =
    association === null
      ? null
      : context.db.getMiotsuObjectiveIssueBinding(
          {
            installationId: association.installationId,
            apiOrigin: association.apiOrigin,
            account: association.account,
            objectiveId: association.objectiveId,
            revision: association.revision
          },
          result.issueId
        )
  if (association === null || binding === null) {
    const task = context.db.tasks.createTask({ runId, spec: 'Record objective evidence' })
    context.db.taskStatus.updateTaskStatus(task.id, 'completed', JSON.stringify(result))
    return task.id
  }
  context.db.taskStatus.updateTaskStatus(binding.taskId, 'completed', JSON.stringify(result))
  context.db.upsertMiotsuObjectiveIssueEvidence({
    installationId: association.installationId,
    apiOrigin: association.apiOrigin,
    account: association.account,
    objectiveId: association.objectiveId,
    revision: association.revision,
    issueId: result.issueId,
    taskId: binding.taskId,
    attempt: 0,
    state: 'verified',
    evidence: observedFromResult(result, binding.baseBranch)
  })
  context.db.setMiotsuObjectiveIssueGate(association, result.issueId, 'passed')
  context.db.tasks.setTaskCompletionGate(binding.taskId, 'passed')
  return binding.taskId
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

    const started = await context.service.start({
      objective: 'obj-01J0EXAMPLE',
      runId: claimed.association.runId
    })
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
      runId: claimed.association.runId,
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
    const started = await context.service.start({
      objective: 'obj-01J0EXAMPLE',
      runId: claimed.association.runId
    })
    expect(started.ok).toBe(false)
    if (started.ok) {
      return
    }
    expect(started.error.code).toBe('objective_state')
    expect(postRequests(context.server, '/start')).toHaveLength(0)
  })

  it('rereads a revised objective and admits a fresh Run instead of reusing the old claim', async () => {
    const context = await createObjectiveTestContext()
    cleanup = context.cleanup
    context.server.beforeClaim = () => {
      context.server.objective = {
        ...context.server.objective,
        revision: 4,
        document: { ...context.server.objective.document, graphVersion: 'graph-2' },
        version: 5
      }
    }
    const claimed = await context.service.claim({
      objective: 'obj-01J0EXAMPLE',
      branch: 'feat/objective-endpoint'
    })
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      return
    }
    expect(claimed.association.revision).toBe(4)
    expect(claimed.association.graphVersion).toBe('graph-2')
    expect(postRequests(context.server, '/claims')).toHaveLength(2)
    expect(postRequests(context.server, '/claims').at(-1)?.headers['if-match']).toBe('"5"')
    expect(
      context.db.getLatestMiotsuObjectiveRun(
        '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
        'https://miotsu.example.test',
        'work',
        'obj-01J0EXAMPLE'
      )?.revision
    ).toBe(4)
  })

  it('does not let a real historical claim replay roll the local claim backwards', async () => {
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
    expect(
      (
        await context.service.start({
          objective: 'obj-01J0EXAMPLE',
          runId: claimed.association.runId
        })
      ).ok
    ).toBe(true)
    const replayed = await context.service.claim({
      objective: 'obj-01J0EXAMPLE',
      branch: 'feat/objective-endpoint'
    })
    expect(replayed.ok).toBe(true)
    if (!replayed.ok) {
      return
    }
    expect(replayed.replayed).toBe(true)
    expect(replayed.association.claimState).toBe('started')
    expect(replayed.association.started).toBe(true)
    expect(replayed.objective.status).toBe('executing')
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
    const started = await reopened.start({
      objective: 'obj-01J0EXAMPLE',
      runId: reclaimed.association.runId
    })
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
    const started = await context.service.start({
      objective: 'obj-01J0EXAMPLE',
      runId: claimed.association.runId
    })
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
    const released = await context.service.release({
      objective: 'obj-01J0EXAMPLE',
      runId: claimed.association.runId,
      reason: 'Workspace closed before execution.'
    })
    expect(released.ok).toBe(true)
    if (!released.ok) {
      return
    }
    expect(released.association.claimState).toBe('released')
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
    if (!claimed.ok) {
      return
    }
    const started = await context.service.start({
      objective: 'obj-01J0EXAMPLE',
      runId: claimed.association.runId
    })
    expect(started.ok).toBe(true)
    const before = postRequests(context.server, '/status').length
    context.server.objective = {
      ...context.server.objective,
      revision: 4,
      document: { ...context.server.objective.document, graphVersion: 'graph-2' }
    }
    const status = await context.service.status({
      objective: 'obj-01J0EXAMPLE',
      runId: claimed.association.runId,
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
      'https://miotsu.example.test',
      'work',
      'obj-01J0EXAMPLE'
    )
    expect(association?.connectionState).toBe('retired')
  })

  it('stops on the principal cancel and never writes again', async () => {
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
    expect(
      (
        await context.service.start({
          objective: 'obj-01J0EXAMPLE',
          runId: claimed.association.runId
        })
      ).ok
    ).toBe(true)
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
      runId: claimed.association.runId,
      state: 'executing'
    })
    expect(status.ok).toBe(false)
    if (status.ok) {
      return
    }
    expect(status.error.detail).toBe('cancelled')
    expect(postRequests(context.server, '/status')).toHaveLength(before)
  })

  it('reuses the same receipt id and never appends twice for one recorded task', async () => {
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
    expect(
      (
        await context.service.start({
          objective: 'obj-01J0EXAMPLE',
          runId: claimed.association.runId
        })
      ).ok
    ).toBe(true)
    seedTaskEvidence(context, claimed.association.runId, result())
    const first = await context.service.evidence({
      objective: 'obj-01J0EXAMPLE',
      runId: claimed.association.runId,
      issueId: 42
    })
    expect(first.ok).toBe(true)
    if (!first.ok) {
      return
    }
    const second = await context.service.evidence({
      objective: 'obj-01J0EXAMPLE',
      runId: claimed.association.runId,
      issueId: 42
    })
    expect(second.ok).toBe(true)
    if (!second.ok) {
      return
    }
    expect(second.receipt.receiptId).toBe(first.receipt.receiptId)
    expect(second.replayed).toBe(true)
    expect(context.server.receipts.size).toBe(1)
  })

  it('returns a historical receipt to an exact retry after completion', async () => {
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
    expect(
      (
        await context.service.start({
          objective: 'obj-01J0EXAMPLE',
          runId: claimed.association.runId
        })
      ).ok
    ).toBe(true)
    seedTaskEvidence(context, claimed.association.runId, result())
    const first = await context.service.evidence({
      objective: 'obj-01J0EXAMPLE',
      runId: claimed.association.runId,
      issueId: 42
    })
    expect(first.ok).toBe(true)
    if (!first.ok) {
      return
    }
    const completed = await context.service.complete({
      objective: 'obj-01J0EXAMPLE',
      runId: claimed.association.runId,
      receiptIds: [first.receipt.receiptId]
    })
    expect(completed.ok).toBe(true)
    const replay = await context.service.evidence({
      objective: 'obj-01J0EXAMPLE',
      runId: claimed.association.runId,
      issueId: 42
    })
    expect(replay.ok).toBe(true)
    if (!replay.ok) {
      return
    }
    expect(replay.replayed).toBe(true)
    expect(replay.receipt.receiptId).toBe(first.receipt.receiptId)
    expect(replay.association.connectionState).toBe('retired')
    expect(context.server.receipts.size).toBe(1)
  })

  it('refuses evidence when Kairo recorded no completed task for the issue', async () => {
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
    expect(
      (
        await context.service.start({
          objective: 'obj-01J0EXAMPLE',
          runId: claimed.association.runId
        })
      ).ok
    ).toBe(true)
    const evidence = await context.service.evidence({
      objective: 'obj-01J0EXAMPLE',
      runId: claimed.association.runId,
      issueId: 42
    })
    expect(evidence.ok).toBe(false)
    if (evidence.ok) {
      return
    }
    expect(evidence.error.detail).toBe('gate_pending')
    expect(context.server.receipts.size).toBe(0)
  })

  it('refuses an out-of-scope changed file instead of accepting a hand-built receipt', async () => {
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
    expect(
      (
        await context.service.start({
          objective: 'obj-01J0EXAMPLE',
          runId: claimed.association.runId
        })
      ).ok
    ).toBe(true)
    seedTaskEvidence(context, claimed.association.runId, result({ changedFiles: ['README.md'] }))
    const evidence = await context.service.evidence({
      objective: 'obj-01J0EXAMPLE',
      runId: claimed.association.runId,
      issueId: 42
    })
    expect(evidence.ok).toBe(false)
    if (evidence.ok) {
      return
    }
    expect(evidence.error.detail).toBe('files_not_allowed')
  })

  it('does not treat any HTTPS URL as a CI result', async () => {
    const objective = objectiveFixture({
      verification: { criteria: ['Tests pass'], requiredTests: ['unit'], requireCi: true }
    })
    const context = await createObjectiveTestContext({ objective })
    cleanup = context.cleanup
    const claimed = await context.service.claim({
      objective: 'obj-01J0EXAMPLE',
      branch: 'feat/objective-endpoint'
    })
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      return
    }
    expect(
      (
        await context.service.start({
          objective: 'obj-01J0EXAMPLE',
          runId: claimed.association.runId
        })
      ).ok
    ).toBe(true)
    seedTaskEvidence(
      context,
      claimed.association.runId,
      result({ ciRefs: ['https://ci.example.test/runs/17'], checks: [] })
    )
    const evidence = await context.service.evidence({
      objective: 'obj-01J0EXAMPLE',
      runId: claimed.association.runId,
      issueId: 42
    })
    expect(evidence.ok).toBe(false)
    if (evidence.ok) {
      return
    }
    expect(evidence.error.detail).toBe('ci_required')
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
    expect(claimed.error.code).toBe('unsupported_capability')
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

  it('records credential loss and stops reporting progress on that authority', async () => {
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
    expect(
      (
        await context.service.start({
          objective: 'obj-01J0EXAMPLE',
          runId: claimed.association.runId
        })
      ).ok
    ).toBe(true)
    await context.store.deleteToken({
      installationId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
      apiOrigin: 'https://miotsu.example.test',
      account: 'work'
    })
    const status = await context.service.status({
      objective: 'obj-01J0EXAMPLE',
      runId: claimed.association.runId,
      state: 'executing'
    })
    expect(status.ok).toBe(false)
    if (status.ok) {
      return
    }
    expect(status.error.code).toBe('credential_missing')
    const association = context.db.getLatestMiotsuObjectiveRun(
      '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
      'https://miotsu.example.test',
      'work',
      'obj-01J0EXAMPLE'
    )
    expect(association?.connectionState).toBe('reauth_required')
  })

  it('surfaces a disconnected Miotsu and keeps the association consistent after a failed POST', async () => {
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
    expect(
      (
        await context.service.start({
          objective: 'obj-01J0EXAMPLE',
          runId: claimed.association.runId
        })
      ).ok
    ).toBe(true)
    // The GET succeeds; the write POST is lost, so the heartbeat's key must survive for its retry.
    context.server.failPostNetwork = true
    const status = await context.service.status({
      objective: 'obj-01J0EXAMPLE',
      runId: claimed.association.runId,
      state: 'executing'
    })
    expect(status.ok).toBe(false)
    if (status.ok) {
      return
    }
    expect(status.error.code).toBe('transport')
    const association = context.db.getLatestMiotsuObjectiveRun(
      '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
      'https://miotsu.example.test',
      'work',
      'obj-01J0EXAMPLE'
    )
    expect(association?.connectionState).toBe('unreachable')
    expect(association?.lastStatusKey).not.toBeNull()
    context.server.failPostNetwork = false
    const retried = await context.service.status({
      objective: 'obj-01J0EXAMPLE',
      runId: claimed.association.runId,
      state: 'executing'
    })
    expect(retried.ok).toBe(true)
    const retriedRequest = postRequests(context.server, '/status').at(-1)
    expect(retriedRequest?.headers['idempotency-key']).toBe(association?.lastStatusKey)
    const after = context.db.getLatestMiotsuObjectiveRun(
      '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
      'https://miotsu.example.test',
      'work',
      'obj-01J0EXAMPLE'
    )
    expect(after?.lastStatusKey).toBeNull()
  })

  it('fails a started claim explicitly and stops renewal', async () => {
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
    expect(
      (
        await context.service.start({
          objective: 'obj-01J0EXAMPLE',
          runId: claimed.association.runId
        })
      ).ok
    ).toBe(true)
    const failed = await context.service.fail({
      objective: 'obj-01J0EXAMPLE',
      runId: claimed.association.runId,
      reason: 'The dependency cannot be updated without widening the allowlist.'
    })
    expect(failed.ok).toBe(true)
    if (!failed.ok) {
      return
    }
    expect(failed.association.claimState).toBe('failed')
    expect(failed.association.connectionState).toBe('retired')
  })
})
