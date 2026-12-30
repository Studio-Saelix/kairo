import { createHash } from 'node:crypto'
import type { Context, Hono, MiddlewareHandler } from 'hono'
import { z } from 'zod'
import { HourlyRateLimiter } from '../artifacts/artifact-limits.js'
import type { Database } from '../db/pool.js'
import type { Logger } from '../logger.js'
import { isAllowedScope } from './authorize-request.js'
import type { CredentialCheck } from './credential-check.js'
import { insertAuthCode } from './identity-store.js'
import { mountServerApproval, SERVER_APPROVAL_PATH } from './server-sign-in-approval.js'
import {
  cancelServerRequest,
  collectServerAnswer,
  confirmServerRequest,
  countOpenServerRequests,
  insertServerRequest,
  POLL_SECONDS,
  REQUEST_ID,
  REQUEST_TTL_SECONDS
} from './server-sign-in-store.js'

export const SERVER_CLIENT_ID = 'orca-server'
const REQUESTS_PATH = '/v1/server-sign-in/requests'
const MAX_OPEN_REQUESTS = 200
const STARTS_PER_WINDOW = 10
const LIMIT_WINDOW_MS = 10 * 60_000
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

const text = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    // oxlint-disable-next-line no-control-regex -- control characters are exactly what this content check rejects.
    .refine((value) => !/[\u0000-\u001f\u007f]/.test(value))

const StartBody = z.object({
  clientId: z.literal(SERVER_CLIENT_ID),
  codeChallenge: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
  codeChallengeMethod: z.literal('S256'),
  state: text(512),
  nonce: text(512),
  scope: z.string().max(200).refine(isAllowedScope),
  machineLabel: text(256),
  machinePlatform: z.enum(['macos', 'linux', 'windows']),
  localProfileId: text(256),
  previousUserId: text(256).optional()
})
const ClaimBody = z.object({ requestId: z.string().regex(REQUEST_ID), claimToken: text(128) })
const ConfirmBody = z.object({
  requestId: z.string().regex(REQUEST_ID),
  userCode: z.string().regex(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/)
})

type SessionCheck = (
  c: Context
) => Promise<{ ok: true; sub: string; familyId: string } | { ok: false; response: Response }>

export type ServerSignInDeps = Readonly<{
  db: Database
  logger: Logger
  publicBaseUrl: string
  pageSecret: Buffer
  credentials: CredentialCheck
  authCodeTtlSeconds: number
  clientIp: (c: Context) => string | null
  sessionAuth: SessionCheck
  jsonBody: MiddlewareHandler
  formBody: MiddlewareHandler
  readJson: (c: Context) => Promise<unknown>
  json: (c: Context, status: number, body: unknown) => Response
  html: (c: Context, status: number, body: string, headers?: Record<string, string>) => Response
  now: () => number
}>

const sha256 = (value: string): Buffer => createHash('sha256').update(value).digest()
const randomToken = (): string =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')
// The alphabet has 32 letters, so no letter is likelier than another.
const randomLetters = (count: number): string =>
  Array.from(
    crypto.getRandomValues(new Uint8Array(count)),
    (byte) => CODE_ALPHABET[byte % 32]
  ).join('')

/** Lets a server that Kairo runs on ask to join an account, and a person decide (ADR-0013). */
export function mountServerSignIn(router: Hono, deps: ServerSignInDeps): void {
  const { db, json, now } = deps
  const origin = new URL(deps.publicBaseUrl).origin
  const starts = new HourlyRateLimiter({ windowMs: LIMIT_WINDOW_MS, now })

  // ---- the server that asks ---------------------------------------------------------------

  router.get('/v1/desktop/auth/clients/:clientId', (c) =>
    c.req.param('clientId') === SERVER_CLIENT_ID
      ? json(c, 200, { clientId: SERVER_CLIENT_ID })
      : json(c, 404, { error: 'unknown_client' })
  )

  router.post(REQUESTS_PATH, deps.jsonBody, async (c) => {
    const body = StartBody.safeParse(await deps.readJson(c))
    if (!body.success) {
      return json(c, 400, { error: 'invalid_request' })
    }
    if (
      !starts.take(deps.clientIp(c) ?? 'unknown', STARTS_PER_WINDOW).allowed ||
      (await countOpenServerRequests(db)) >= MAX_OPEN_REQUESTS
    ) {
      return json(c, 429, { error: 'too_many_requests' })
    }
    const { clientId: _client, codeChallengeMethod: _method, ...request } = body.data
    const id = randomLetters(12)
    const claimToken = randomToken()
    const userCode = `${randomLetters(4)}-${randomLetters(4)}`
    await insertServerRequest(db, {
      ...request,
      id,
      claimHash: sha256(claimToken),
      userCode,
      previousUserId: request.previousUserId ?? null
    })
    return json(c, 201, {
      requestId: id,
      claimToken,
      userCode,
      verificationUrl: `${origin}${SERVER_APPROVAL_PATH}/${id}`,
      intervalSeconds: POLL_SECONDS,
      expiresInSeconds: REQUEST_TTL_SECONDS
    })
  })

  router.post(`${REQUESTS_PATH}/poll`, deps.jsonBody, async (c) => {
    const body = ClaimBody.safeParse(await deps.readJson(c))
    if (!body.success) {
      return json(c, 400, { error: 'invalid_request' })
    }
    const code = randomToken()
    const codeHash = sha256(code)
    const redirectUri = `${origin}${SERVER_APPROVAL_PATH}`
    const answer = await db.withTransaction(async (tx) => {
      const collected = await collectServerAnswer(tx, {
        id: body.data.requestId,
        claimHash: sha256(body.data.claimToken),
        codeHash
      })
      if (collected.kind === 'approved') {
        const { kind: _kind, ...grant } = collected
        await insertAuthCode(tx, {
          ...grant,
          codeHash,
          clientId: SERVER_CLIENT_ID,
          redirectUri,
          ttlSeconds: deps.authCodeTtlSeconds
        })
      }
      return collected.kind
    })
    switch (answer) {
      case 'unknown':
        return json(c, 404, { error: 'unknown_request' })
      case 'approved':
        return json(c, 200, { status: 'approved', code, redirectUri })
      case 'refused':
        return json(c, 200, { status: 'denied' })
      case 'over':
        return json(c, 200, { status: 'expired' })
      case 'too_soon':
        return json(c, 200, { status: 'slow_down', intervalSeconds: POLL_SECONDS * 2 })
      case 'pending':
        return json(c, 200, { status: 'pending' })
    }
  })

  router.post(`${REQUESTS_PATH}/close`, deps.jsonBody, async (c) => {
    const body = ClaimBody.safeParse(await deps.readJson(c))
    if (!body.success) {
      return json(c, 400, { error: 'invalid_request' })
    }
    await cancelServerRequest(db, {
      id: body.data.requestId,
      claimHash: sha256(body.data.claimToken)
    })
    return c.body(null, 204)
  })

  // ---- the desktop that started it --------------------------------------------------------

  router.post(`${REQUESTS_PATH}/confirm`, deps.jsonBody, async (c) => {
    const auth = await deps.sessionAuth(c)
    if (!auth.ok) {
      return auth.response
    }
    const body = ConfirmBody.safeParse(await deps.readJson(c))
    if (!body.success) {
      return json(c, 400, { error: 'invalid_request' })
    }
    const confirmed = await confirmServerRequest(db, {
      id: body.data.requestId,
      userCode: body.data.userCode,
      familyId: auth.familyId
    })
    return confirmed ? c.body(null, 204) : json(c, 404, { error: 'unknown_request' })
  })

  mountServerApproval(router, deps)
}
