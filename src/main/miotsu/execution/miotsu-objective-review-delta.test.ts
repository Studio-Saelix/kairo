import { afterEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import type {
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunResult
} from '../../../shared/miotsu/miotsu-objective-types'
import { MiotsuObjectiveService } from './miotsu-objective-service'
import {
  createObjectiveTestContext,
  objectiveFixture,
  type FakeObjectiveServer
} from './miotsu-objective-test-fixture'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  KAIRO_OBJECTIVE_EXECUTION_CAPABILITIES,
  type MiotsuObjectiveExecutionCapabilities
} from './miotsu-objective-execution-constraints'
import { buildMiotsuObjectiveReceipt } from './miotsu-objective-receipt'
import { parseMiotsuObjective } from './miotsu-objective-model'
import { parseEtagVersion } from './miotsu-objective-api'
import {
  redactMiotsuSecretText,
  redactMiotsuSecretsDeep
} from '../../../shared/miotsu/miotsu-secret-redaction'

let cleanup: (() => Promise<void>) | null = null
let extraCleanup: (() => Promise<void>) | null = null

afterEach(async () => {
  await cleanup?.()
  await extraCleanup?.()
  cleanup = null
  extraCleanup = null
})

const INSTALLATION = '3f2504e0-4f89-41d3-9a0c-0305e82c3301'
const API_ORIGIN = 'https://miotsu.example.test'
const ACCOUNT = 'work'
const OBJECTIVE = 'obj-01J0EXAMPLE'

function capabilities(
  overrides: Partial<MiotsuObjectiveExecutionCapabilities['enforcements']> = {}
): MiotsuObjectiveExecutionCapabilities {
  return {
    ...KAIRO_OBJECTIVE_EXECUTION_CAPABILITIES,
    enforcements: {
      ...KAIRO_OBJECTIVE_EXECUTION_CAPABILITIES.enforcements,
      ...overrides
    }
  }
}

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
    review: {
      outcome: 'approved',
      ref: 'https://code.example.test/acme/miotsu/pull/17#review'
    },
    limitations: [],
    completedAt: '2026-12-02T12:00:00Z',
    outcome: 'completed',
    ...overrides
  }
}

function claim() {
  return {
    claimId: 'clm-review-delta',
    objectiveId: OBJECTIVE,
    revision: 3,
    graphVersion: objectiveFixture().document.graphVersion,
    consumerId: 'token-1',
    executionRef: 'kairo-ref',
    branch: 'feat/objective-endpoint',
    executionTarget: 'interactive' as const,
    state: 'started' as const,
    active: true,
    claimedAt: '2026-12-02T09:05:00Z',
    expiresAt: '2026-12-02T09:35:00Z',
    version: 1
  }
}

function postRequests(server: FakeObjectiveServer, suffix: string) {
  return server.requests.filter(
    (request) => request.method === 'POST' && request.url.endsWith(suffix)
  )
}

function seedEvidence(
  context: Awaited<ReturnType<typeof createObjectiveTestContext>>,
  runId: string,
  value: MiotsuObjectiveRunResult
): void {
  const association = context.db.getMiotsuObjectiveRunByRunId(runId)
  if (association === null) {
    throw new Error('missing association')
  }
  const binding = context.db.getMiotsuObjectiveIssueBinding(
    {
      installationId: association.installationId,
      apiOrigin: association.apiOrigin,
      account: association.account,
      objectiveId: association.objectiveId,
      revision: association.revision
    },
    value.issueId
  )
  if (binding === null) {
    throw new Error('missing binding')
  }
  context.db.upsertMiotsuObjectiveIssueEvidence({
    installationId: association.installationId,
    apiOrigin: association.apiOrigin,
    account: association.account,
    objectiveId: association.objectiveId,
    revision: association.revision,
    issueId: value.issueId,
    taskId: binding.taskId,
    attempt: 0,
    state: 'verified',
    evidence: {
      observedAt: value.completedAt,
      issue: { present: true, identifier: value.identifier, state: 'open' },
      repository: {
        state: 'clean',
        baseBranch: binding.baseBranch,
        headSha: value.implementationSha
      },
      implementation: {
        branch: value.branch,
        headSha: value.implementationSha!,
        changedFiles: value.changedFiles ?? [],
        prRefs: value.prRefs ?? []
      },
      checks: value.checks ?? [],
      tests: value.tests.map((test) => ({
        command: test.name,
        status: test.status,
        headSha: value.implementationSha!
      })),
      review: {
        verdict: 'approve',
        ref: value.review.ref!,
        findingsRecorded: true,
        findings: []
      },
      criteria: value.criteria,
      limitations: value.limitations ?? []
    }
  })
  context.db.setMiotsuObjectiveIssueGate(association, value.issueId, 'passed')
  context.db.tasks.setTaskCompletionGate(binding.taskId, 'passed')
}

describe('Miotsu objective review delta', () => {
  it('refuses an objective before the claim when no executor can enforce it', async () => {
    const context = await createObjectiveTestContext({
      execution: { capabilities: capabilities({ branchAncestry: false }) }
    })
    cleanup = context.cleanup
    const claimed = await context.service.claim({
      objective: OBJECTIVE,
      branch: 'feat/objective-endpoint'
    })
    expect(claimed.ok).toBe(false)
    if (claimed.ok) {
      return
    }
    expect(claimed.error.code).toBe('unsupported_capability')
    expect(postRequests(context.server, '/claims')).toHaveLength(0)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test reads a fixed SQLite count.
    const runs = context.db.db
      .prepare('SELECT COUNT(*) AS count FROM miotsu_objective_runs')
      .get() as { count: number }
    expect(runs.count).toBe(0)
  })

  it('fences start when the selected executor cannot enforce the objective', async () => {
    const context = await createObjectiveTestContext()
    cleanup = context.cleanup
    const claimed = await context.service.claim({
      objective: OBJECTIVE,
      branch: 'feat/objective-endpoint'
    })
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      return
    }
    const restricted = new MiotsuObjectiveService({
      store: context.store,
      db: context.db,
      apiTransport: context.server.transport,
      ownerId: 'owner-restricted',
      execution: { capabilities: capabilities({ workspaceSelection: false }) }
    })
    const started = await restricted.start({
      objective: OBJECTIVE,
      runId: claimed.association.runId
    })
    expect(started.ok).toBe(false)
    if (started.ok) {
      return
    }
    expect(started.error.code).toBe('unsupported_capability')
    expect(postRequests(context.server, '/start')).toHaveLength(0)
  })

  it('refuses a work report for a Run that does not own the objective', async () => {
    const context = await createObjectiveTestContext()
    cleanup = context.cleanup
    const claimed = await context.service.claim({
      objective: OBJECTIVE,
      branch: 'feat/objective-endpoint'
    })
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      return
    }
    const before = context.db.getMiotsuObjectiveRunByRunId(claimed.association.runId)
    const evidence = await context.service.evidence({
      objective: OBJECTIVE,
      runId: 'run-someone-else',
      issueId: 42
    })
    expect(evidence.ok).toBe(false)
    if (evidence.ok) {
      return
    }
    expect(evidence.error.detail).toBe('run_mismatch')
    expect(context.db.getMiotsuObjectiveRunByRunId(claimed.association.runId)).toEqual(before)
  })

  it('reuses the stored pending intent after a lost claim reply', async () => {
    const context = await createObjectiveTestContext()
    cleanup = context.cleanup
    context.server.loseReplyOnce = '/claims'
    const first = await context.service.claim({
      objective: OBJECTIVE,
      branch: 'feat/objective-endpoint'
    })
    expect(first.ok).toBe(false)
    const retried = await context.service.claim({
      objective: OBJECTIVE,
      branch: 'feat/objective-endpoint'
    })
    expect(retried.ok).toBe(true)
    if (!retried.ok) {
      return
    }
    const posts = postRequests(context.server, '/claims')
    expect(posts).toHaveLength(2)
    expect(posts[1].headers['idempotency-key']).toBe(posts[0].headers['idempotency-key'])
    expect(posts[1].body).toMatchObject({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test reads the JSON body it sent.
      executionRef: (posts[0].body as { executionRef: string }).executionRef
    })
  })

  it('does not let a delayed claim response settle a competing intent', async () => {
    const context = await createObjectiveTestContext()
    cleanup = context.cleanup
    const key = {
      installationId: INSTALLATION,
      apiOrigin: API_ORIGIN,
      account: ACCOUNT,
      objectiveId: OBJECTIVE,
      revision: 3,
      graphVersion: 'graph-1'
    }
    const base = {
      ...key,
      graphVersion: 'graph-1',
      branch: 'feat/objective-endpoint',
      repository: 'acme/miotsu',
      baseBranch: 'main',
      executionTarget: 'interactive' as const,
      credentialFingerprint: 'fingerprint'
    }
    const first = context.db.beginMiotsuObjectiveClaimIntent({
      ...base,
      executionRef: 'ref-first',
      claimKey: 'key-first'
    })
    context.db.abandonMiotsuObjectiveClaimIntent(first, first.credentialFingerprint)
    const second = context.db.beginMiotsuObjectiveClaimIntent({
      ...base,
      executionRef: 'ref-second',
      claimKey: 'key-second'
    })
    context.db.commitMiotsuObjectiveClaimIntent(first, 'run-stale')
    const stored = context.db.getMiotsuObjectiveClaimIntent(key)
    expect(stored?.state).toBe('pending')
    expect(stored?.executionRef).toBe(second.executionRef)
    expect(stored?.claimKey).toBe(second.claimKey)
  })

  it('keeps a historical claim reply out of current status and connection fields', async () => {
    const context = await createObjectiveTestContext()
    cleanup = context.cleanup
    const claimed = await context.service.claim({
      objective: OBJECTIVE,
      branch: 'feat/objective-endpoint'
    })
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      return
    }
    expect(
      (
        await context.service.start({
          objective: OBJECTIVE,
          runId: claimed.association.runId
        })
      ).ok
    ).toBe(true)
    context.db.updateMiotsuObjectiveRun(claimed.association, { connectionState: 'unreachable' })
    context.server.beforeClaim = () => {
      context.server.failRead = true
    }
    const replayed = await context.service.claim({
      objective: OBJECTIVE,
      branch: 'feat/objective-endpoint'
    })
    expect(replayed.ok).toBe(true)
    if (!replayed.ok) {
      return
    }
    expect(replayed.association.objectiveStatus).toBe('executing')
    expect(replayed.association.claimState).toBe('started')
    expect(replayed.association.connectionState).toBe('unreachable')
  })

  it('reuses a status key only for the same sanitized body', async () => {
    const context = await createObjectiveTestContext()
    cleanup = context.cleanup
    const claimed = await context.service.claim({
      objective: OBJECTIVE,
      branch: 'feat/objective-endpoint'
    })
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      return
    }
    expect(
      (
        await context.service.start({
          objective: OBJECTIVE,
          runId: claimed.association.runId
        })
      ).ok
    ).toBe(true)
    context.server.loseReplyOnce = '/status'
    const lost = await context.service.status({
      objective: OBJECTIVE,
      runId: claimed.association.runId,
      state: 'blocked',
      message: 'first'
    })
    expect(lost.ok).toBe(false)
    const association = context.db.getMiotsuObjectiveRunByRunId(claimed.association.runId)
    expect(association?.lastStatusKey).not.toBeNull()
    expect(association?.lastStatusMessage).toBe('first')
    const changed = await context.service.status({
      objective: OBJECTIVE,
      runId: claimed.association.runId,
      state: 'blocked',
      message: 'second'
    })
    expect(changed.ok).toBe(true)
    const sent = postRequests(context.server, '/status').at(-1)
    expect(sent?.headers['idempotency-key']).not.toBe(association?.lastStatusKey)
    expect(sent?.body).toMatchObject({ state: 'blocked', message: 'second' })
  })

  it('persists a fresh stale observation before refusing status', async () => {
    const context = await createObjectiveTestContext()
    cleanup = context.cleanup
    const claimed = await context.service.claim({
      objective: OBJECTIVE,
      branch: 'feat/objective-endpoint'
    })
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      return
    }
    expect(
      (
        await context.service.start({
          objective: OBJECTIVE,
          runId: claimed.association.runId
        })
      ).ok
    ).toBe(true)
    context.server.objective = {
      ...context.server.objective,
      status: 'stale',
      claims: context.server.objective.claims.map((entry) => ({
        ...entry,
        state: 'stale' as const,
        active: false
      }))
    }
    const status = await context.service.status({
      objective: OBJECTIVE,
      runId: claimed.association.runId,
      state: 'executing'
    })
    expect(status.ok).toBe(false)
    if (status.ok) {
      return
    }
    expect(status.error.detail).toBe('inactive_claim')
    const association = context.db.getMiotsuObjectiveRunByRunId(claimed.association.runId)
    expect(association?.claimState).toBe('stale')
    expect(association?.objectiveStatus).toBe('stale')
  })

  it('never turns a generic task result into an objective receipt', async () => {
    const context = await createObjectiveTestContext()
    cleanup = context.cleanup
    const claimed = await context.service.claim({
      objective: OBJECTIVE,
      branch: 'feat/objective-endpoint'
    })
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      return
    }
    expect(
      (
        await context.service.start({
          objective: OBJECTIVE,
          runId: claimed.association.runId
        })
      ).ok
    ).toBe(true)
    const association = context.db.getMiotsuObjectiveRunByRunId(claimed.association.runId)!
    const binding = context.db.getMiotsuObjectiveIssueBinding(
      {
        installationId: association.installationId,
        apiOrigin: association.apiOrigin,
        account: association.account,
        objectiveId: association.objectiveId,
        revision: association.revision
      },
      42
    )!
    context.db.taskStatus.updateTaskStatus(binding.taskId, 'completed', JSON.stringify(result()))
    const evidence = await context.service.evidence({
      objective: OBJECTIVE,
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

  it('rejects a response that does not match the submitted receipt tuple', async () => {
    const context = await createObjectiveTestContext()
    cleanup = context.cleanup
    const claimed = await context.service.claim({
      objective: OBJECTIVE,
      branch: 'feat/objective-endpoint'
    })
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      return
    }
    expect(
      (
        await context.service.start({
          objective: OBJECTIVE,
          runId: claimed.association.runId
        })
      ).ok
    ).toBe(true)
    seedEvidence(context, claimed.association.runId, result())
    context.server.tamperEvidenceResponse = true
    const evidence = await context.service.evidence({
      objective: OBJECTIVE,
      runId: claimed.association.runId,
      issueId: 42
    })
    expect(evidence.ok).toBe(false)
    if (evidence.ok) {
      return
    }
    expect(evidence.error.code).toBe('invalid_response')
  })

  it('replays a lost evidence receipt instead of trusting the local cache', async () => {
    const context = await createObjectiveTestContext()
    cleanup = context.cleanup
    const claimed = await context.service.claim({
      objective: OBJECTIVE,
      branch: 'feat/objective-endpoint'
    })
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      return
    }
    expect(
      (
        await context.service.start({
          objective: OBJECTIVE,
          runId: claimed.association.runId
        })
      ).ok
    ).toBe(true)
    seedEvidence(context, claimed.association.runId, result())
    context.server.loseReplyOnce = '/evidence'
    const lost = await context.service.evidence({
      objective: OBJECTIVE,
      runId: claimed.association.runId,
      issueId: 42
    })
    expect(lost.ok).toBe(false)
    const replayed = await context.service.evidence({
      objective: OBJECTIVE,
      runId: claimed.association.runId,
      issueId: 42
    })
    expect(replayed.ok).toBe(true)
    if (!replayed.ok) {
      return
    }
    expect(replayed.replayed).toBe(true)
    expect(postRequests(context.server, '/evidence')).toHaveLength(2)
    expect(postRequests(context.server, '/evidence')[1].headers['idempotency-key']).toBe(
      postRequests(context.server, '/evidence')[0].headers['idempotency-key']
    )
  })

  it('recovers a lost completion from the authoritative read, not by trusting the local receipt', async () => {
    const context = await createObjectiveTestContext()
    cleanup = context.cleanup
    const claimed = await context.service.claim({
      objective: OBJECTIVE,
      branch: 'feat/objective-endpoint'
    })
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      return
    }
    expect(
      (
        await context.service.start({
          objective: OBJECTIVE,
          runId: claimed.association.runId
        })
      ).ok
    ).toBe(true)
    seedEvidence(context, claimed.association.runId, result())
    const evidence = await context.service.evidence({
      objective: OBJECTIVE,
      runId: claimed.association.runId,
      issueId: 42
    })
    expect(evidence.ok).toBe(true)
    if (!evidence.ok) {
      return
    }
    context.server.loseReplyOnce = '/complete'
    const lost = await context.service.complete({
      objective: OBJECTIVE,
      runId: claimed.association.runId,
      receiptIds: [evidence.receipt.receiptId]
    })
    expect(lost.ok).toBe(false)
    const replayed = await context.service.complete({
      objective: OBJECTIVE,
      runId: claimed.association.runId,
      receiptIds: [evidence.receipt.receiptId]
    })
    expect(replayed.ok).toBe(true)
    // The read proves Miotsu accepted the completion, so the retry resumes the transition
    // instead of sending a second completion. A locally stored receipt alone would not pass.
    expect(postRequests(context.server, '/complete')).toHaveLength(1)
  })

  it('replays a release that committed before its reply was lost', async () => {
    const context = await createObjectiveTestContext()
    cleanup = context.cleanup
    const claimed = await context.service.claim({
      objective: OBJECTIVE,
      branch: 'feat/objective-endpoint'
    })
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      return
    }
    context.server.loseReplyOnce = '/release'
    const first = await context.service.release({
      objective: OBJECTIVE,
      runId: claimed.association.runId,
      reason: 'Workspace closed.'
    })
    expect(first.ok).toBe(false)
    const replayed = await context.service.release({
      objective: OBJECTIVE,
      runId: claimed.association.runId,
      reason: 'Workspace closed.'
    })
    expect(replayed.ok).toBe(true)
    if (!replayed.ok) {
      return
    }
    expect(replayed.association.claimState).toBe('released')
    expect(postRequests(context.server, '/release')).toHaveLength(2)
  })

  it('refuses an old release tuple after the objective was amended', async () => {
    const context = await createObjectiveTestContext()
    cleanup = context.cleanup
    const claimed = await context.service.claim({
      objective: OBJECTIVE,
      branch: 'feat/objective-endpoint'
    })
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      return
    }
    expect(
      (
        await context.service.release({
          objective: OBJECTIVE,
          runId: claimed.association.runId,
          reason: 'Workspace closed.'
        })
      ).ok
    ).toBe(true)
    const before = postRequests(context.server, '/release').length
    context.server.objective = {
      ...context.server.objective,
      revision: context.server.objective.revision + 1,
      document: {
        ...context.server.objective.document,
        graphVersion: `${context.server.objective.document.graphVersion}-amended`
      }
    }
    const repeated = await context.service.release({
      objective: OBJECTIVE,
      runId: claimed.association.runId,
      reason: 'Workspace closed.'
    })
    expect(repeated.ok).toBe(false)
    if (repeated.ok) {
      return
    }
    expect(repeated.error.detail).toBe('revision_superseded')
    expect(postRequests(context.server, '/release')).toHaveLength(before)
  })

  it('reuses the durable owner after a restart instead of a 30-minute local lease', async () => {
    const context = await createObjectiveTestContext()
    cleanup = context.cleanup
    const claimed = await context.service.claim({
      objective: OBJECTIVE,
      branch: 'feat/objective-endpoint'
    })
    expect(claimed.ok).toBe(true)
    if (!claimed.ok) {
      return
    }
    expect(
      (
        await context.service.start({
          objective: OBJECTIVE,
          runId: claimed.association.runId
        })
      ).ok
    ).toBe(true)
    context.db.close()
    const reopenedDb = new OrchestrationDb(join(context.directory, 'orchestration.db'))
    extraCleanup = async () => reopenedDb.close()
    const reopened = new MiotsuObjectiveService({
      store: context.store,
      db: reopenedDb,
      apiTransport: context.server.transport
    })
    const status = await reopened.status({
      objective: OBJECTIVE,
      runId: claimed.association.runId,
      state: 'executing'
    })
    expect(status.ok).toBe(true)
  })

  it('refuses a secret-bearing branch before it can be persisted or sent', async () => {
    const context = await createObjectiveTestContext()
    cleanup = context.cleanup
    const claimed = await context.service.claim({
      objective: OBJECTIVE,
      branch: 'feat/sct_savedtokenvalue123456'
    })
    expect(claimed.ok).toBe(false)
    expect(postRequests(context.server, '/claims')).toHaveLength(0)
    expect(context.server.requests.map((request) => JSON.stringify(request.body))).not.toContain(
      'sct_savedtokenvalue123456'
    )
  })

  it('rejects an explicit null allowlist and null optional arrays', () => {
    const objective = objectiveFixture()
    const withNullPaths: MiotsuObjectiveRecord = {
      ...objective,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test supplies an invalid JSON value.
      repositories: [{ ...objective.repositories[0], allowedPaths: null } as never]
    }
    expect(parseMiotsuObjective(withNullPaths)).toBeNull()
    expect(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test supplies an invalid JSON value.
      parseMiotsuObjective({
        ...objectiveFixture(),
        requiredWork: null
      } as unknown)
    ).toBeNull()
  })

  it('redacts tokens and signed URLs at the output boundary', () => {
    expect(redactMiotsuSecretText('token sct_savedtokenvalue123456')).not.toContain(
      'sct_savedtokenvalue123456'
    )
    expect(
      redactMiotsuSecretText('https://files.example.test/a/report.pdf?signature=abc&expires=1')
    ).toBe('[redacted-url]')
    expect(
      redactMiotsuSecretsDeep({
        url: 'https://files.example.test/a/report.pdf?signature=abc'
      })
    ).toEqual({ url: '[redacted-url]' })
  })

  it('accepts only a strong quoted ETag', () => {
    expect(parseEtagVersion('"3"')).toBe(3)
    expect(parseEtagVersion('3')).toBeNull()
    expect(parseEtagVersion("'3'")).toBeNull()
    expect(parseEtagVersion('W/"3"')).toBeNull()
  })

  it('refuses a receipt without an observed PR head, review reference or corroborated CI', () => {
    const objective = objectiveFixture()
    const built = buildMiotsuObjectiveReceipt(objective, claim(), result())
    expect(built.ok).toBe(true)

    const noHead = buildMiotsuObjectiveReceipt(objective, claim(), {
      ...result(),
      prRefs: [{ url: 'https://code.example.test/acme/miotsu/pull/17', number: 17 }]
    })
    expect(noHead.ok).toBe(false)
    if (!noHead.ok) {
      expect(noHead.code).toBe('sha_mismatch')
    }

    const noReview = buildMiotsuObjectiveReceipt(objective, claim(), {
      ...result(),
      review: { outcome: 'approved' }
    })
    expect(noReview.ok).toBe(false)
    if (!noReview.ok) {
      expect(noReview.code).toBe('review_unobserved')
    }

    const ciObjective = objectiveFixture({
      verification: { criteria: ['Tests pass'], requiredTests: ['unit'], requireCi: true }
    })
    const bareCi = buildMiotsuObjectiveReceipt(ciObjective, claim(), {
      ...result(),
      checks: [],
      ciRefs: ['https://ci.example.test/runs/17']
    })
    expect(bareCi.ok).toBe(false)
    if (!bareCi.ok) {
      expect(bareCi.code).toBe('ci_required')
    }

    const wrongHeadCi = buildMiotsuObjectiveReceipt(ciObjective, claim(), {
      ...result(),
      checks: [
        {
          name: 'ci',
          status: 'passed',
          url: 'https://ci.example.test/runs/17'
        }
      ],
      ciRefs: ['https://ci.example.test/runs/17']
    })
    expect(wrongHeadCi.ok).toBe(false)
    if (!wrongHeadCi.ok) {
      expect(wrongHeadCi.code).toBe('ci_unverified')
    }
  })
})
