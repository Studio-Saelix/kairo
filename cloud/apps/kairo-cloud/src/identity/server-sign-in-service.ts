import { createHash, timingSafeEqual } from 'node:crypto'
import type { Context, Hono, MiddlewareHandler } from 'hono'
import { z } from 'zod'
import { HourlyRateLimiter } from '../artifacts/artifact-limits.js'
import { findConsoleAccount } from '../console/console-store.js'
import { CONSOLE_COOKIE, cookieValue } from '../console/console-cookie.js'
import type { Database } from '../db/pool.js'
import type { Logger } from '../logger.js'
import { isAllowedScope } from './authorize-request.js'
import type { CredentialCheck, CredentialRefusal } from './credential-check.js'
import { findAccountById, insertAuditEvent, insertAuthCode, type AccountRow } from './identity-store.js'
import { createRequestToken, verifyRequestToken } from './request-token.js'
import {
  renderServerApproval,
  renderServerSignInDone,
  renderServerSignInFirst
} from './server-sign-in-page.js'
import {
  answerServerRequest,
  cancelServerRequest,
  collectServerAnswer,
  confirmServerRequest,
  countOpenServerRequests,
  countWrongCode,
  findOpenServerRequest,
  insertServerRequest,
  POLL_SECONDS,
  REQUEST_TTL_SECONDS,
  type OpenServerRequest
} from './server-sign-in-store.js'

export const SERVER_CLIENT_ID = 'orca-server'
const REQUESTS_PATH = '/v1/server-sign-in/requests'
export const SERVER_APPROVAL_PATH = '/connect'
const PAGE_TTL_MS = 10 * 60_000
const MAX_OPEN_REQUESTS = 200
const STARTS_PER_WINDOW = 10
const PAGE_VIEWS_PER_WINDOW = 60
const LIMIT_WINDOW_MS = 10 * 60_000
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const REQUEST_ID = /^[A-Z2-9]{12}$/

const text = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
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
  Array.from(crypto.getRandomValues(new Uint8Array(count)), (byte) => CODE_ALPHABET[byte % 32]).join('')
const bareCode = (value: string): string => value.toUpperCase().replaceAll(/[\s-]/g, '')

/** Lets a server that Kairo runs on ask to join an account, and a person decide (ADR-0013). */
export function mountServerSignIn(router: Hono, deps: ServerSignInDeps): void {
  const { db, logger, pageSecret, credentials, json, html, now } = deps
  const origin = new URL(deps.publicBaseUrl).origin
  const limiter = new HourlyRateLimiter({ windowMs: LIMIT_WINDOW_MS, now })

  const isAllowed = (c: Context, purpose: string, limit: number): boolean =>
    limiter.take(`${purpose}\0${deps.clientIp(c) ?? 'unknown'}`, limit).allowed

  const audit = async (accountId: string, kind: string): Promise<void> => {
    try {
      await insertAuditEvent(db, { accountId, kind })
    } catch (error) {
      logger.warn('audit write failed', { kind, error: error instanceof Error ? error.name : 'unknown' })
    }
  }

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
      !isAllowed(c, 'start', STARTS_PER_WINDOW) ||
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

  // ---- the person who decides -------------------------------------------------------------

  // A page is bound to one request and, once someone is known, to their account.
  const pageFields = (id: string, accountId: string | null): string =>
    `kairo-connect/v1\n${id}\n${accountId ?? ''}`
  // Stands for the authenticator code given a moment ago to sign in on this same page.
  const provenFields = (id: string, accountId: string): string =>
    `kairo-connect-proven/v1\n${id}\n${accountId}`

  const over = (c: Context): Response =>
    html(
      c,
      404,
      renderServerSignInDone(
        'This request is over',
        'It was answered, cancelled, or waited more than 5 minutes. Start again from Kairo.'
      )
    )

  const askToSignIn = (
    c: Context,
    id: string,
    status = 200,
    shown: { email?: string; error?: string; headers?: Record<string, string> } = {}
  ): Response =>
    html(
      c,
      status,
      renderServerSignInFirst({
        path: `${SERVER_APPROVAL_PATH}/${id}`,
        fields: { csrf: createRequestToken(pageSecret, pageFields(id, null), now() + PAGE_TTL_MS) },
        ...(shown.email ? { email: shown.email } : {}),
        ...(shown.error ? { error: shown.error } : {})
      }),
      shown.headers
    )

  const startedFrom = (
    request: OpenServerRequest,
    accountId: string
  ): { machineName: string | null } | null =>
    request.confirmation?.accountId === accountId
      ? { machineName: request.confirmation.machineName }
      : null

  const askToDecide = (
    c: Context,
    request: OpenServerRequest,
    account: AccountRow,
    codeGiven: boolean,
    status = 200,
    shown: { error?: string; headers?: Record<string, string> } = {}
  ): Response =>
    html(
      c,
      status,
      renderServerApproval({
        path: `${SERVER_APPROVAL_PATH}/${request.id}`,
        fields: {
          csrf: createRequestToken(
            pageSecret,
            pageFields(request.id, account.id),
            now() + PAGE_TTL_MS
          ),
          account: account.id,
          ...(codeGiven
            ? {
                proven: createRequestToken(
                  pageSecret,
                  provenFields(request.id, account.id),
                  now() + PAGE_TTL_MS
                )
              }
            : {})
        },
        request,
        account,
        codeGiven,
        startedFrom: startedFrom(request, account.id),
        ...(shown.error ? { error: shown.error } : {})
      }),
      shown.headers
    )

  const consoleAccount = async (c: Context): Promise<AccountRow | null> => {
    const token = cookieValue(c.req.header('cookie'), CONSOLE_COOKIE)
    const accountId = token ? await findConsoleAccount(db, sha256(token)) : null
    const account = accountId ? await findAccountById(db, accountId) : null
    return account && !account.disabledAt ? account : null
  }

  const retryHeaders = (refusal: CredentialRefusal): { headers?: Record<string, string> } =>
    refusal.retryAfterSeconds === undefined
      ? {}
      : { headers: { 'Retry-After': String(refusal.retryAfterSeconds) } }

  const stopped = (c: Context, refusal: CredentialRefusal): Response =>
    html(
      c,
      refusal.status,
      renderServerSignInDone('Sign-in could not continue', refusal.message),
      retryHeaders(refusal).headers
    )

  // Null when wrong codes just closed the request.
  const noteWrongCode = async (request: OpenServerRequest, accountId: string): Promise<boolean> => {
    const closed = await countWrongCode(db, request.id)
    if (closed) {
      await audit(accountId, 'host_request_locked')
    }
    return closed
  }

  const locked = (c: Context): Response =>
    html(
      c,
      403,
      renderServerSignInDone(
        'Too many wrong codes',
        'The computer can’t join with this request any more. Start again from Kairo.'
      )
    )

  router.get(`${SERVER_APPROVAL_PATH}/:id`, async (c) => {
    if (!isAllowed(c, 'page', PAGE_VIEWS_PER_WINDOW)) {
      return html(c, 429, renderServerSignInDone('Too many tries', 'Wait a few minutes, then try again.'))
    }
    const id = c.req.param('id').toUpperCase()
    const request = REQUEST_ID.test(id) ? await findOpenServerRequest(db, id) : null
    if (!request) {
      return over(c)
    }
    const account = await consoleAccount(c)
    return account ? askToDecide(c, request, account, false) : askToSignIn(c, id)
  })

  router.post(`${SERVER_APPROVAL_PATH}/:id`, deps.formBody, async (c) => {
    const site = c.req.header('sec-fetch-site')
    if (site !== undefined && site !== 'same-origin') {
      return html(c, 403, renderServerSignInDone('This page can’t be used', 'Open the link from Kairo again.'))
    }
    const form = z.record(z.string(), z.unknown()).parse(await c.req.parseBody())
    const field = (name: string): string => {
      const value = form[name]
      return typeof value === 'string' ? value : ''
    }
    const id = c.req.param('id').toUpperCase()
    const request = REQUEST_ID.test(id) ? await findOpenServerRequest(db, id) : null
    if (!request) {
      return over(c)
    }
    const ip = deps.clientIp(c)
    const action = field('action')

    if (action === 'sign-in') {
      if (!verifyRequestToken(pageSecret, field('csrf'), pageFields(id, null), now())) {
        return askToSignIn(c, id, 400, { error: 'This page was open too long. Try again.' })
      }
      const email = field('email').trim()
      const result = await credentials.password({
        email,
        password: field('password'),
        totp: field('totp').trim(),
        ip
      })
      if (result.ok) {
        return askToDecide(c, request, result.account, true)
      }
      return result.show === 'stop'
        ? stopped(c, result)
        : askToSignIn(c, id, result.status, { email, error: result.message, ...retryHeaders(result) })
    }

    const accountId = field('account')
    const proven = verifyRequestToken(pageSecret, field('proven'), provenFields(id, accountId), now())
    const signedIn = await consoleAccount(c)
    const known = proven ? await findAccountById(db, accountId) : signedIn
    if (
      !known ||
      known.disabledAt ||
      known.id !== accountId ||
      !verifyRequestToken(pageSecret, field('csrf'), pageFields(id, accountId), now())
    ) {
      return askToSignIn(c, id, 401, { error: 'Sign in again to answer this.' })
    }
    if (action === 'refuse') {
      if (!(await answerServerRequest(db, { id, accountId, status: 'refused' }))) {
        return over(c)
      }
      await audit(accountId, 'host_request_refused')
      return html(
        c,
        200,
        renderServerSignInDone('Refused', 'The computer didn’t join. You can close this page.')
      )
    }
    if (action !== 'approve') {
      return askToDecide(c, request, known, proven, 400)
    }

    if (
      !startedFrom(request, accountId) &&
      !sameCode(bareCode(field('user_code')), bareCode(request.userCode))
    ) {
      return (await noteWrongCode(request, accountId))
        ? locked(c)
        : askToDecide(c, request, known, proven, 401, {
            error: 'That isn’t the code on the server’s screen.'
          })
    }
    let approved = false
    if (proven) {
      approved = await answerServerRequest(db, { id, accountId, status: 'approved' })
    } else {
      const result = await credentials.code({ account: known, totp: field('totp').trim(), ip }, async (tx) => {
        approved = await answerServerRequest(tx, { id, accountId, status: 'approved' })
      })
      if (!result.ok) {
        if (result.reason === 'wrong_code' && (await noteWrongCode(request, accountId))) {
          return locked(c)
        }
        return result.show === 'stop'
          ? stopped(c, result)
          : askToDecide(c, request, known, false, result.status, {
              error: result.message,
              ...retryHeaders(result)
            })
      }
    }
    if (!approved) {
      return over(c)
    }
    await audit(accountId, 'host_request_approved')
    return html(
      c,
      200,
      renderServerSignInDone('It can join', 'The computer connects in a few seconds. You can close this page.')
    )
  })
}

function sameCode(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}
