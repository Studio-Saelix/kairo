import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { Config } from '../config.js'
import type { Database } from '../db/pool.js'
import { checkReadiness } from '../db/readiness.js'
import { openSecretText, SecretBoxError } from '../auth/secret-box.js'
import { advanceTotpStep, findAccountById, insertAuditEvent, revokeFamily, revokeHostKeysForMachine } from '../identity/identity-store.js'
import { CONSOLE_CLIENT_ID } from '../identity/authorize-request.js'
import {
  redeemAuthorizationCode,
  type AuthorizationRedemptionInput
} from '../identity/identity-service.js'
import { derivePageSecret } from '../identity/request-token.js'
import { TOTP_STEP_SECONDS, verifyTotpStep } from '../auth/totp.js'
import { errorFields, type Logger } from '../logger.js'
import type { ArtifactBlobStore } from '../artifacts/artifact-blob-store.js'
import { isArtifactSlug } from '../artifacts/artifact-slug.js'
import { markArtifactDeleted } from '../artifacts/artifact-store.js'
import { CONSOLE_HEADERS } from './console-page.js'
import { CONSOLE_ASSETS } from './console-assets.js'
import {
  renderArtifactsPage,
  renderAuditPage,
  renderConnectorsPage,
  renderConsoleError,
  renderDeliveriesPage,
  renderHostsPage,
  renderOverviewPage,
  type ConsoleSessionInfo,
  type SectionResult
} from './console-pages.js'
import {
  CONSOLE_TOKEN_GRACE_MS,
  consumeConsoleSession,
  insertConsoleFamily,
  insertConsoleSession,
  liveArtifactExists,
  liveMachineExists,
  revokeConsoleSession,
  revokeMachine,
  type ConsoleSessionRow
} from './console-store.js'
import {
  listAuditRows,
  listBots,
  listConsoleArtifacts,
  listDeliveryBacklog,
  listDeliveryOutcomes,
  listGitHubInstallations,
  listGitHubLinks,
  listHosts,
  listTriggers,
  summarizeArtifacts
} from './console-read-store.js'

export const CONSOLE_COOKIE = '__Host-kairo-console'
const LOGIN_COOKIE = '__Host-kairo_console_login'
const CONSOLE_PROFILE_ID = 'console'
const CONSOLE_SESSION_TTL_SECONDS = 12 * 60 * 60
const LOGIN_COOKIE_TTL_SECONDS = 10 * 60
// A step-up TOTP must have been entered inside this window; advanceTotpStep also makes it one-use.
export const STEP_UP_WINDOW_MS = 5 * 60_000
const MAX_ACTION_BODY_BYTES = 8 * 1024
const CONTROL = /[\u0000-\u001f\u007f]/

type ConsoleSession = ConsoleSessionRow

export type ConsoleDeps = Readonly<{
  db: Database
  logger: Logger
  config: Config
  encryptionKey: Buffer
  expectedMigration: number
  // The artifact blob store is optional: without the artifact surface, rows are still soft-deleted.
  blobs?: ArtifactBlobStore
  now?: () => number
}>

const sha256 = (value: string | Buffer): Buffer => createHash('sha256').update(value).digest()

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

function randomToken(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')
}

function cookieValue(c: Context, name: string): string | null {
  const header = c.req.header('cookie')
  if (!header) return null
  const part = header
    .split(';')
    .map((value) => value.trim())
    .find((value) => value.startsWith(`${name}=`))
  if (!part) return null
  try {
    return decodeURIComponent(part.slice(name.length + 1))
  } catch {
    return null
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

export function createConsoleRoutes(deps: ConsoleDeps): Hono<{ Variables: { consoleSession: ConsoleSession } }> {
  const { db, logger, config } = deps
  const now = deps.now ?? (() => Date.now())
  const pageSecret = derivePageSecret(config.session.signingKey)
  const callbackUrl = `${config.publicBaseUrl}/admin/callback`
  const router = new Hono<{ Variables: { consoleSession: ConsoleSession } }>()

  const noStore = (c: Context): void => {
    c.header('Cache-Control', 'no-store')
    c.header('Pragma', 'no-cache')
  }

  const json = (c: Context, status: number, body: unknown): Response => {
    noStore(c)
    return c.json(body, status as 200)
  }

  const html = (c: Context, status: number, body: string): Response => {
    noStore(c)
    return c.html(body, status as 200)
  }

  const consoleHeaders: MiddlewareHandler = async (c, next) => {
    for (const [name, value] of Object.entries(CONSOLE_HEADERS)) c.header(name, value)
    await next()
    for (const [name, value] of Object.entries(CONSOLE_HEADERS)) c.header(name, value)
  }

  // Bound to the session row rather than the rotating cookie, so a used token's replacement does
  // not invalidate the CSRF value already rendered in the page.
  const consoleCsrf = (sessionId: string): string =>
    createHmac('sha256', pageSecret).update(`kairo-console-csrf/v1\n${sessionId}`).digest('base64url')

  const consoleCookie = (token: string): string =>
    `${CONSOLE_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${CONSOLE_SESSION_TTL_SECONDS}; Secure`

  const loginCookie = (state: string, nonce: string, verifier: string): string => {
    const payload = Buffer.from(JSON.stringify({ state, nonce, verifier })).toString('base64url')
    const signature = createHmac('sha256', pageSecret)
      .update(`kairo-console-login/v1\n${payload}`)
      .digest('base64url')
    return `${LOGIN_COOKIE}=${encodeURIComponent(`${payload}.${signature}`)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${LOGIN_COOKIE_TTL_SECONDS}; Secure`
  }

  const readLogin = (c: Context): { state: string; nonce: string; verifier: string } | null => {
    const raw = cookieValue(c, LOGIN_COOKIE)
    if (!raw) return null
    const separator = raw.lastIndexOf('.')
    if (separator <= 0) return null
    const payload = raw.slice(0, separator)
    const presented = raw.slice(separator + 1)
    const expected = createHmac('sha256', pageSecret)
      .update(`kairo-console-login/v1\n${payload}`)
      .digest('base64url')
    if (!safeEqual(presented, expected)) return null
    try {
      const parsed = asRecord(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')))
      if (
        typeof parsed.state !== 'string' ||
        typeof parsed.nonce !== 'string' ||
        typeof parsed.verifier !== 'string'
      ) {
        return null
      }
      return { state: parsed.state, nonce: parsed.nonce, verifier: parsed.verifier }
    } catch {
      return null
    }
  }

  const audit = async (event: {
    accountId: string | null
    machineId?: string | null
    kind: string
    detail?: Record<string, unknown>
  }): Promise<void> => {
    try {
      await insertAuditEvent(db, event)
    } catch (caught) {
      logger.warn('console audit write failed', {
        kind: event.kind,
        error: caught instanceof Error ? caught.name : 'unknown'
      })
    }
  }

  const unauthorized = (c: Context): Response => {
    if (c.req.path.startsWith('/admin/api/')) return json(c, 401, { error: 'unauthorized' })
    return c.redirect('/admin/login', 302)
  }

  const requireSession: MiddlewareHandler<{ Variables: { consoleSession: ConsoleSession } }> = async (
    c,
    next
  ) => {
    const presented = cookieValue(c, CONSOLE_COOKIE)
    if (!presented) return unauthorized(c)
    const nextToken = randomToken()
    const used = await consumeConsoleSession(db, {
      presentedTokenHash: sha256(presented),
      nextTokenHash: sha256(nextToken),
      maxAgeSeconds: CONSOLE_SESSION_TTL_SECONDS,
      rotateAfterMs: config.console.tokenRotateAfterMs,
      graceMs: CONSOLE_TOKEN_GRACE_MS
    })
    if (!used) return unauthorized(c)
    // Only a scheduled rotation replaces the cookie; parallel requests keep the one they have.
    if (used.rotated) c.header('Set-Cookie', consoleCookie(nextToken), { append: true })
    c.set('consoleSession', used.session)
    await next()
  }

  // Deployment-wide data has no owning account, so it is gated on the configured operator list.
  // An empty list fails closed rather than treating every signed-in account as an operator.
  const requireOperator: MiddlewareHandler<{ Variables: { consoleSession: ConsoleSession } }> = async (
    c,
    next
  ) => {
    if (!config.console.operatorAccountIds.includes(c.get('consoleSession').accountId)) {
      return json(c, 403, { error: 'operator_only' })
    }
    await next()
  }

  const csrfGuard: MiddlewareHandler<{ Variables: { consoleSession: ConsoleSession } }> = async (
    c,
    next
  ) => {
    const session = c.get('consoleSession')
    const origin = c.req.header('origin')
    const presented = c.req.header('x-kairo-csrf') ?? ''
    const expected = consoleCsrf(session.id)
    if (!origin || origin !== config.publicBaseUrl || !presented || !safeEqual(presented, expected)) {
      // The rejection is the only write; the requested action does not run.
      await audit({ accountId: session.accountId, kind: 'console_csrf_rejected' })
      return json(c, 403, { error: 'csrf' })
    }
    await next()
  }

  const readActionFields = async (c: Context): Promise<Record<string, string>> => {
    const contentType = c.req.header('content-type') ?? ''
    let body: unknown
    if (contentType.includes('application/json')) {
      body = await c.req.json().catch(() => null)
    } else {
      body = await c.req.parseBody().catch(() => null)
    }
    const record = asRecord(body)
    const fields: Record<string, string> = {}
    for (const [key, value] of Object.entries(record)) {
      if (typeof value === 'string') fields[key] = value
      else if (Array.isArray(value) && typeof value[0] === 'string') fields[key] = value[0]
    }
    return fields
  }

  // Returns a refusal response, or null after consuming a fresh TOTP step.
  const requireStepUp = async (
    c: Context,
    accountId: string,
    code: string | undefined
  ): Promise<Response | null> => {
    if (!code) return json(c, 403, { error: 'step_up_required' })
    const account = await findAccountById(db, accountId)
    if (!account || account.disabledAt) return json(c, 401, { error: 'unauthorized' })
    let secret: string
    try {
      secret = openSecretText(deps.encryptionKey, account.totpSecret)
    } catch (caught) {
      if (!(caught instanceof SecretBoxError)) throw caught
      logger.error('console TOTP secret could not be decrypted', { accountId })
      return json(c, 403, { error: 'step_up_invalid' })
    }
    const matched = verifyTotpStep(secret, code, now())
    if (matched === null) return json(c, 403, { error: 'step_up_invalid' })
    const stepStartedAt = matched * TOTP_STEP_SECONDS * 1000
    if (now() - stepStartedAt > STEP_UP_WINDOW_MS) return json(c, 403, { error: 'step_up_invalid' })
    // One accepted step per account: the same code cannot authorise a second action.
    if (!(await advanceTotpStep(db, accountId, matched))) {
      return json(c, 403, { error: 'step_up_invalid' })
    }
    return null
  }

  const payloadTooLarge = (c: Context): Response => json(c, 413, { error: 'payload_too_large' })
  const actionBody = bodyLimit({ maxSize: MAX_ACTION_BODY_BYTES, onError: payloadTooLarge })

  // ---- sign-in ---------------------------------------------------------------------------

  const startSignIn = (c: Context): Response => {
    const state = randomToken()
    const nonce = randomToken()
    const verifier = randomToken()
    const target = new URL('/v1/desktop/auth/authorize', config.publicBaseUrl)
    target.searchParams.set('client_id', CONSOLE_CLIENT_ID)
    target.searchParams.set('response_type', 'code')
    target.searchParams.set('redirect_uri', callbackUrl)
    target.searchParams.set('scope', 'openid profile')
    target.searchParams.set('nonce', nonce)
    target.searchParams.set('state', state)
    target.searchParams.set('code_challenge', sha256(verifier).toString('base64url'))
    target.searchParams.set('code_challenge_method', 'S256')
    target.searchParams.set('local_profile_id', CONSOLE_PROFILE_ID)
    target.searchParams.set('sign_in_from', 'console')
    noStore(c)
    c.header('Set-Cookie', loginCookie(state, nonce, verifier), { append: true })
    return c.redirect(target.toString(), 302)
  }

  const callback = async (c: Context): Promise<Response> => {
    const login = readLogin(c)
    if (!login) return html(c, 400, renderConsoleError('This sign-in expired. Start again.'))
    if (c.req.query('error')) {
      c.header('Set-Cookie', `${LOGIN_COOKIE}=; Path=/; Max-Age=0; Secure`, { append: true })
      return html(c, 400, renderConsoleError('Sign-in was not approved.'))
    }
    const code = c.req.query('code') ?? ''
    const state = c.req.query('state') ?? ''
    if (!code || !safeEqual(state, login.state)) {
      return html(c, 400, renderConsoleError('This sign-in could not be verified.'))
    }

    const redemption: AuthorizationRedemptionInput = {
      code,
      codeVerifier: login.verifier,
      nonce: login.nonce,
      redirectUri: callbackUrl,
      state,
      localProfileId: CONSOLE_PROFILE_ID
    }
    const redeemed = await redeemAuthorizationCode({ db, now }, redemption, CONSOLE_CLIENT_ID)
    if (!redeemed.ok) {
      return html(
        c,
        redeemed.status === 403 ? 403 : 400,
        renderConsoleError('Sign-in could not be completed.')
      )
    }

    const token = randomToken()
    await db.withTransaction(async (tx) => {
      const familyId = await insertConsoleFamily(tx, redeemed.account.id)
      await insertConsoleSession(tx, {
        accountId: redeemed.account.id,
        familyId,
        tokenHash: sha256(token),
        ttlSeconds: CONSOLE_SESSION_TTL_SECONDS,
        userAgent: c.req.header('user-agent') ?? null
      })
    })
    await audit({ accountId: redeemed.account.id, kind: 'console_session_created' })
    noStore(c)
    c.header('Set-Cookie', consoleCookie(token), { append: true })
    c.header('Set-Cookie', `${LOGIN_COOKIE}=; Path=/; Max-Age=0; Secure`, { append: true })
    return c.redirect('/admin', 303)
  }

  const signOut = async (c: Context): Promise<Response> => {
    const session = c.get('consoleSession')
    await db.withTransaction(async (tx) => {
      await revokeConsoleSession(tx, session.id)
      await revokeFamily(tx, session.familyId, 'console_sign_out')
    })
    await audit({ accountId: session.accountId, kind: 'console_signed_out' })
    noStore(c)
    c.header('Set-Cookie', `${CONSOLE_COOKIE}=; Path=/; Max-Age=0; Secure`, { append: true })
    return c.body(null, 204)
  }

  // ---- read surface ----------------------------------------------------------------------

  const accountIdOf = (c: Context): string => c.get('consoleSession').accountId

  const isOperator = (session: ConsoleSession): boolean =>
    config.console.operatorAccountIds.includes(session.accountId)

  // A section never turns a failed query into an empty table: it carries the failure to the page.
  const section = async <T>(run: () => Promise<T>): Promise<SectionResult<T>> => {
    try {
      return { ok: true, value: await run() }
    } catch (caught) {
      logger.warn('console page query failed', errorFields(caught))
      return { ok: false }
    }
  }

  const pageIdentity = (c: Context): {
    session: ConsoleSessionInfo
    csrfToken: string
    operator: boolean
  } => {
    const session = c.get('consoleSession')
    return {
      session: { email: session.email, displayName: session.displayName },
      csrfToken: consoleCsrf(session.id),
      operator: isOperator(session)
    }
  }

  const overviewPage = async (c: Context): Promise<Response> => {
    const identity = pageIdentity(c)
    const accountId = accountIdOf(c)
    const [hosts, outcomes, artifacts, audit] = await Promise.all([
      section(() => listHosts(db, accountId)),
      section(() => listDeliveryOutcomes(db, accountId)),
      section(() => summarizeArtifacts(db, accountId)),
      section(() => listAuditRows(db, accountId))
    ])
    const readiness = identity.operator
      ? await section(() => checkReadiness(db, deps.expectedMigration, logger))
      : ({ ok: false } as const)
    return html(
      c,
      200,
      renderOverviewPage({
        ...identity,
        expectedMigration: deps.expectedMigration,
        readiness,
        hosts,
        outcomes,
        artifacts,
        audit
      })
    )
  }

  const hostsPage = async (c: Context): Promise<Response> => {
    const identity = pageIdentity(c)
    const accountId = accountIdOf(c)
    const [hosts, bots, triggers] = await Promise.all([
      section(() => listHosts(db, accountId)),
      section(() => listBots(db, accountId)),
      section(() => listTriggers(db, accountId))
    ])
    return html(c, 200, renderHostsPage({ ...identity, hosts, bots, triggers }))
  }

  const connectorsPage = async (c: Context): Promise<Response> => {
    const identity = pageIdentity(c)
    const accountId = accountIdOf(c)
    const [links, installations] = await Promise.all([
      section(() => listGitHubLinks(db, accountId)),
      section(() => listGitHubInstallations(db, accountId))
    ])
    return html(c, 200, renderConnectorsPage({ ...identity, links, installations }))
  }

  const deliveriesPage = async (c: Context): Promise<Response> => {
    const identity = pageIdentity(c)
    const accountId = accountIdOf(c)
    const [hosts, backlog, outcomes] = await Promise.all([
      section(() => listHosts(db, accountId)),
      section(() => listDeliveryBacklog(db, accountId)),
      section(() => listDeliveryOutcomes(db, accountId))
    ])
    return html(c, 200, renderDeliveriesPage({ ...identity, hosts, backlog, outcomes }))
  }

  const artifactsPage = async (c: Context): Promise<Response> => {
    const identity = pageIdentity(c)
    const accountId = accountIdOf(c)
    const [artifacts, summary] = await Promise.all([
      section(() => listConsoleArtifacts(db, accountId)),
      section(() => summarizeArtifacts(db, accountId))
    ])
    return html(
      c,
      200,
      renderArtifactsPage({
        ...identity,
        artifacts,
        summary,
        publicUrl: config.artifacts.publicUrl ?? config.publicBaseUrl
      })
    )
  }

  const auditPage = async (c: Context): Promise<Response> => {
    const identity = pageIdentity(c)
    const audit = await section(() => listAuditRows(db, accountIdOf(c)))
    return html(c, 200, renderAuditPage({ ...identity, audit }))
  }

  // ---- actions ---------------------------------------------------------------------------

  const deleteArtifact = async (c: Context): Promise<Response> => {
    const session = c.get('consoleSession')
    const slug = c.req.param('slug') ?? ''
    if (!isArtifactSlug(slug)) return json(c, 404, { error: 'artifact_not_found' })
    // Authorise the target first: a stale slug must not consume the operator's TOTP step.
    if (!(await liveArtifactExists(db, session.accountId, slug))) {
      return json(c, 404, { error: 'artifact_not_found' })
    }
    const fields = await readActionFields(c)
    const refusal = await requireStepUp(c, session.accountId, fields.totp)
    if (refusal) return refusal

    const deleted = await db.withTransaction(async (tx) => {
      const id = await markArtifactDeleted(tx, session.accountId, slug)
      if (id === null) return false
      await insertAuditEvent(tx, { accountId: session.accountId, kind: 'console_artifact_deleted' })
      return true
    })
    if (!deleted) return json(c, 404, { error: 'artifact_not_found' })
    if (deps.blobs) {
      // Never log the slug: it is the public link.
      await deps.blobs
        .removeArtifact({ accountId: session.accountId, slug })
        .catch((caught: unknown) => logger.warn('console artifact blobs not removed', errorFields(caught)))
    }
    return json(c, 200, { deleted: true, slug })
  }

  const revokeMachineAction = async (c: Context): Promise<Response> => {
    const session = c.get('consoleSession')
    const machineId = c.req.param('machineId') ?? ''
    if (machineId.length === 0 || machineId.length > 200 || CONTROL.test(machineId)) {
      return json(c, 404, { error: 'machine_not_found' })
    }
    // Authorise the target first: an unknown id must not consume the operator's TOTP step.
    if (!(await liveMachineExists(db, session.accountId, machineId))) {
      return json(c, 404, { error: 'machine_not_found' })
    }
    const fields = await readActionFields(c)
    const refusal = await requireStepUp(c, session.accountId, fields.totp)
    if (refusal) return refusal

    const revoked = await db.withTransaction(async (tx) => {
      if (!(await revokeMachine(tx, session.accountId, machineId))) return false
      await revokeHostKeysForMachine(tx, session.accountId, machineId)
      await insertAuditEvent(tx, {
        accountId: session.accountId,
        machineId,
        kind: 'console_machine_revoked'
      })
      return true
    })
    if (!revoked) return json(c, 404, { error: 'machine_not_found' })
    return json(c, 200, { revoked: true, machineId })
  }

  // ---- routes ----------------------------------------------------------------------------

  router.use('/admin', consoleHeaders)
  router.use('/admin/*', consoleHeaders)

  router.get('/admin/login', startSignIn)
  router.get('/admin/sign-in', startSignIn)
  router.get('/admin/callback', callback)
  router.get('/admin/assets/:name', (c) => {
    const asset = CONSOLE_ASSETS.get(c.req.param('name'))
    if (!asset) return c.notFound()
    noStore(c)
    return c.body(asset.body, 200, { 'Content-Type': asset.contentType })
  })

  router.post('/admin/sign-out', requireSession, csrfGuard, signOut)
  router.get('/admin', requireSession, overviewPage)
  router.get('/admin/hosts', requireSession, hostsPage)
  router.get('/admin/connectors', requireSession, connectorsPage)
  router.get('/admin/deliveries', requireSession, deliveriesPage)
  router.get('/admin/artifacts', requireSession, artifactsPage)
  router.get('/admin/audit', requireSession, auditPage)

  router.get('/admin/api/hosts', requireSession, async (c) =>
    json(c, 200, { hosts: await listHosts(db, accountIdOf(c)) })
  )
  router.get('/admin/api/bots', requireSession, async (c) =>
    json(c, 200, {
      source: 'hello-snapshot',
      note: "Copies from each host's last hello; the host owns the live bots and rules.",
      bots: await listBots(db, accountIdOf(c)),
      triggers: await listTriggers(db, accountIdOf(c))
    })
  )
  router.get('/admin/api/github', requireSession, async (c) =>
    json(c, 200, {
      links: await listGitHubLinks(db, accountIdOf(c)),
      installations: await listGitHubInstallations(db, accountIdOf(c))
    })
  )
  router.get('/admin/api/deliveries', requireSession, async (c) =>
    json(c, 200, {
      machines: await listDeliveryBacklog(db, accountIdOf(c)),
      recent: await listDeliveryOutcomes(db, accountIdOf(c))
    })
  )
  router.get('/admin/api/artifacts', requireSession, async (c) =>
    json(c, 200, { artifacts: await listConsoleArtifacts(db, accountIdOf(c)) })
  )
  router.get('/admin/api/audit', requireSession, async (c) =>
    json(c, 200, { events: await listAuditRows(db, accountIdOf(c)) })
  )
  router.get('/admin/api/readiness', requireSession, requireOperator, async (c) =>
    json(c, 200, {
      readiness: await checkReadiness(db, deps.expectedMigration, logger)
    })
  )

  router.post(
    '/admin/api/artifacts/:slug/delete',
    requireSession,
    csrfGuard,
    actionBody,
    deleteArtifact
  )
  router.post(
    '/admin/api/machines/:machineId/revoke',
    requireSession,
    csrfGuard,
    actionBody,
    revokeMachineAction
  )

  router.onError((caught, c) => {
    logger.error('console request failed', {
      path: c.req.path,
      ...errorFields(caught)
    })
    if (c.req.path.startsWith('/admin/api/')) return json(c, 500, { error: 'internal' })
    return html(c, 500, renderConsoleError('Something went wrong.'))
  })

  return router
}
