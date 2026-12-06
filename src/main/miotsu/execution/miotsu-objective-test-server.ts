import type { MiotsuApiTransport } from '../credentials/miotsu-api-client'
import type { MiotsuObjectiveRecord } from '../../../shared/miotsu/miotsu-objective-types'
import { objectiveFixture } from './miotsu-objective-test-data'

import type { RecordedRequest, StoredResponse } from './miotsu-objective-test-server-types'

export type { RecordedRequest } from './miotsu-objective-test-server-types'

export class FakeObjectiveServer {
  readonly requests: RecordedRequest[] = []
  readonly transport: MiotsuApiTransport
  objective: MiotsuObjectiveRecord
  readonly receipts = new Map<string, Record<string, unknown>>()
  failNetwork = false
  failPostNetwork = false
  failRead = false
  tamperEvidenceResponse = false
  loseReplyOnce: string | null = null
  beforeClaim: (() => void) | null = null
  private readonly idempotent = new Map<string, { status: number; body: unknown }>()

  constructor(
    objective?: MiotsuObjectiveRecord,
    /** Miotsu canonicalizes a claim branch to refs/heads/x. */
    private readonly prefixClaimBranch = false
  ) {
    this.objective = structuredClone(objective ?? objectiveFixture())
    this.transport = {
      request: async (url: string, init: RequestInit): Promise<Response> => {
        if (this.failNetwork || (this.failPostNetwork && init.method === 'POST')) {
          throw new Error('network down')
        }
        const response = await this.handle(url, init)
        if (this.loseReplyOnce !== null && url.includes(this.loseReplyOnce)) {
          this.loseReplyOnce = null
          throw new Error('network down after the server committed')
        }
        return response
      }
    }
  }

  requestCount(kind: string): number {
    return this.requests.filter((request) => request.url.includes(kind)).length
  }

  private async handle(url: string, init: RequestInit): Promise<Response> {
    const parsed = new URL(url)
    const method = init.method ?? 'GET'
    const headers = Object.fromEntries(new Headers(init.headers).entries())
    const rawBody = init.body === undefined ? null : String(init.body)
    const body: unknown = rawBody === null ? null : JSON.parse(rawBody)
    this.requests.push({
      method,
      url: `${parsed.pathname}${parsed.search}`,
      headers,
      body
    })
    const route = parsed.pathname.replace('/api/integrations/saelix-connect/v1', '')
    const key = headers['idempotency-key']

    if (route === `/objectives/${this.objective.objectiveId}` && method === 'GET') {
      if (this.failRead) {
        throw new Error('read unavailable')
      }
      return this.json(200, this.objective)
    }
    if (route === `/objectives/${this.objective.objectiveId}/claims` && method === 'POST') {
      this.beforeClaim?.()
      this.beforeClaim = null
      if (key !== undefined) {
        const stored = this.idempotent.get(key)
        if (stored !== undefined) {
          return this.json(stored.status, stored.body, { 'idempotent-replayed': 'true' })
        }
      }
      const precondition = this.checkIfMatch(headers)
      if (precondition !== null) {
        return precondition
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The fake has just parsed JSON it produced from the request body.
      const claimBody = body as {
        executionRef: string
        branch: string
        executionTarget: 'interactive' | 'ci'
      }
      const live = this.objective.claims.find(
        (claim) => claim.state === 'claimed' || claim.state === 'started' || claim.state === 'stale'
      )
      if (live !== undefined && live.executionRef !== claimBody.executionRef) {
        return this.rejection(409, 'scope_conflict')
      }
      const claim =
        live ??
        ({
          claimId: 'clm-01J0EXAMPLE',
          objectiveId: this.objective.objectiveId,
          revision: this.objective.revision,
          graphVersion: this.objective.document.graphVersion,
          consumerId: 'token-1',
          executionRef: claimBody.executionRef,
          branch: this.prefixClaimBranch ? `refs/heads/${claimBody.branch}` : claimBody.branch,
          executionTarget: claimBody.executionTarget,
          state: 'claimed',
          active: true,
          claimedAt: '2026-12-02T09:05:00Z',
          expiresAt: '2026-12-02T09:35:00Z',
          version: 1
        } satisfies MiotsuObjectiveRecord['claims'][number])
      if (live === undefined) {
        this.objective = {
          ...this.objective,
          status: 'claimed',
          claims: [...this.objective.claims, claim],
          version: this.objective.version + 1,
          updatedAt: '2026-12-02T09:05:00Z'
        }
      }
      const response: StoredResponse = {
        status: live === undefined ? 201 : 200,
        body: { objective: this.objective, claim }
      }
      if (key !== undefined) {
        this.idempotent.set(key, response)
      }
      return this.json(response.status, response.body)
    }
    const claimRoute = new RegExp(
      `^/objectives/${this.objective.objectiveId}/claims/([^/]+)/(start|status|evidence|complete|cancel|release|fail)$`
    ).exec(route)
    if (claimRoute !== null && method === 'POST') {
      const claimId = decodeURIComponent(claimRoute[1])
      const operation = claimRoute[2]
      const replay =
        operation === 'evidence' ? this.replay('evidence', key) : this.replay(operation, key)
      if (replay !== null) {
        return replay
      }
      const precondition = this.checkIfMatch(headers)
      if (precondition !== null) {
        return precondition
      }
      const claim = this.objective.claims.find((entry) => entry.claimId === claimId)
      if (claim === undefined) {
        return this.rejection(409, 'inactive_claim')
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The fake has just parsed JSON it produced from the request body.
      const tuple = body as { revision: number; graphVersion: string; executionRef: string }
      if (
        tuple.revision !== this.objective.revision ||
        tuple.graphVersion !== this.objective.document.graphVersion ||
        tuple.executionRef !== claim.executionRef
      ) {
        return this.rejection(409, 'inactive_claim')
      }
      if (operation === 'start') {
        if (claim.state === 'claimed' || claim.state === 'stale') {
          this.replaceClaim({
            ...claim,
            state: 'started',
            active: true,
            startedAt: '2026-12-02T09:06:00Z'
          })
          this.objective = {
            ...this.objective,
            status: 'executing',
            version: this.objective.version + 1
          }
        } else if (claim.state !== 'started') {
          return this.rejection(409, 'inactive_claim')
        }
        return this.json(200, this.objective)
      }
      if (claim.state !== 'started' && operation !== 'release') {
        return this.rejection(409, 'inactive_claim')
      }
      if (operation === 'status') {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The fake has just parsed JSON it produced from the request body.
        const status = body as { state: 'executing' | 'blocked' | 'waiting' | 'failed' }
        this.replaceClaim({
          ...claim,
          state: status.state === 'failed' ? 'failed' : 'started',
          lastReportAt: '2026-12-02T09:07:00Z'
        })
        this.objective = {
          ...this.objective,
          status:
            status.state === 'failed'
              ? 'failed'
              : status.state === 'executing'
                ? 'executing'
                : this.objective.status,
          version: this.objective.version + 1
        }
        const response: StoredResponse = { status: 200, body: this.objective }
        if (key !== undefined) {
          this.idempotent.set(`status:${key}`, response)
        }
        return this.json(response.status, response.body)
      }
      if (operation === 'evidence') {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The fake has just parsed JSON it produced from the request body.
        const receipt = body as Record<string, unknown>
        const receiptId = String(receipt.receiptId)
        this.receipts.set(receiptId, receipt)
        this.objective = { ...this.objective, version: this.objective.version + 1 }
        const returned = this.tamperEvidenceResponse
          ? { ...receipt, objectiveId: 'obj-other' }
          : receipt
        const response: StoredResponse = {
          status: 201,
          body: { receipt: returned, objectiveVersion: this.objective.version }
        }
        if (key !== undefined) {
          this.idempotent.set(`evidence:${key}`, response)
        }
        return this.json(response.status, response.body)
      }
      if (operation === 'complete') {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The fake has just parsed JSON it produced from the request body.
        const receiptIds = (body as { receiptIds: string[] }).receiptIds
        if (receiptIds.length === 0) {
          return this.rejection(409, 'evidence_required')
        }
        this.replaceClaim({ ...claim, state: 'completed', active: false })
        this.objective = {
          ...this.objective,
          status: 'completed',
          version: this.objective.version + 1
        }
        const response: StoredResponse = { status: 200, body: this.objective }
        if (key !== undefined) {
          this.idempotent.set(`complete:${key}`, response)
        }
        return this.json(response.status, response.body)
      }
      if (operation === 'release') {
        if (claim.state !== 'claimed' && claim.state !== 'released') {
          return this.rejection(409, 'inactive_claim')
        }
        if (claim.state === 'claimed') {
          this.replaceClaim({ ...claim, state: 'released', active: false })
          this.objective = {
            ...this.objective,
            status: 'available',
            version: this.objective.version + 1
          }
        }
        return this.json(200, this.objective)
      }
      if (operation === 'fail') {
        if (claim.state !== 'started' && claim.state !== 'failed') {
          return this.rejection(409, 'inactive_claim')
        }
        if (claim.state === 'started') {
          this.replaceClaim({ ...claim, state: 'failed', active: false })
          this.objective = {
            ...this.objective,
            status: 'failed',
            version: this.objective.version + 1
          }
        }
        return this.json(200, this.objective)
      }
      this.replaceClaim({ ...claim, state: 'cancelled', active: false })
      this.objective = {
        ...this.objective,
        status: 'cancelled',
        version: this.objective.version + 1
      }
      return this.json(200, this.objective)
    }
    return new Response(null, { status: 404 })
  }

  private replaceClaim(claim: MiotsuObjectiveRecord['claims'][number]): void {
    this.objective = {
      ...this.objective,
      claims: this.objective.claims.map((entry) =>
        entry.claimId === claim.claimId ? claim : entry
      )
    }
  }

  private checkIfMatch(headers: Record<string, string>): Response | null {
    const expected = `"${this.objective.version}"`
    if (headers['if-match'] !== expected) {
      return this.rejection(412, 'stale_revision', 'precondition_failed')
    }
    return null
  }

  private rejection(status: number, rejectionCode: string, code = 'conflict'): Response {
    return this.json(status, {
      error: { code, message: rejectionCode, details: { rejectionCode } }
    })
  }

  private replay(prefix: string, key: string | undefined): Response | null {
    const stored = key === undefined ? undefined : this.idempotent.get(`${prefix}:${key}`)
    return stored === undefined
      ? null
      : this.json(stored.status, stored.body, { 'idempotent-replayed': 'true' })
  }

  private json(status: number, body: unknown, extraHeaders: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: {
        'content-type': 'application/json',
        etag: `"${this.objective.version}"`,
        ...extraHeaders
      }
    })
  }
}
