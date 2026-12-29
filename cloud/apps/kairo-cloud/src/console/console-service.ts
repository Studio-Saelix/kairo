import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { Hono, type Context, type MiddlewareHandler } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { Config } from '../config.js'
import type { Database } from '../db/pool.js'
import { checkReadiness } from '../db/readiness.js'
import type { DeliveryNotifier } from '../connector/connector-notifier.js'
import { listReportingHosts, listWork, WORK_ROW_LIMIT } from '../work/work-store.js'
import { createConsoleActionRoutes } from '../actions/console-action-routes.js'
import type { ConsoleAnswers } from '../actions/console-answers.js'
import type { ConsoleChatRelay } from '../chats/console-chat-relay.js'
import { consoleChatStream } from '../chats/console-chat-stream.js'
import { consoleLiveStream } from './console-live.js'
import { openSecretText, SecretBoxError } from '../auth/secret-box.js'
import {
  advanceTotpStep,
  findAccountById,
  insertAuditEvent,
  revokeFamily
} from '../identity/identity-store.js'
import { CONSOLE_CLIENT_ID } from '../identity/authorize-request.js'
import {
  redeemAuthorizationCode,
  type AuthorizationRedemptionInput
} from '../identity/identity-service.js'
import { derivePageSecret } from '../identity/request-token.js'
import { teamOf } from '../teams/team-store.js'
import { TOTP_STEP_SECONDS, verifyTotpStep } from '../auth/totp.js'
import { errorFields, type Logger } from '../logger.js'
import type { ArtifactBlobStore } from '../artifacts/artifact-blob-store.js'
import { isArtifactSlug } from '../artifacts/artifact-slug.js'
import { markArtifactDeleted } from '../artifacts/artifact-store.js'
import { CONSOLE_COOKIE, cookieValue } from './console-cookie.js'
import { CONSOLE_HEADERS } from './console-page.js'
import { loadConsoleAssets } from './console-assets.js'
import { renderConsoleError, renderConsoleShell } from './console-shell.js'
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
  ARTIFACT_LIMIT,
  AUDIT_LIMIT,
  DELIVERY_OUTCOME_LIMIT,
  HOST_LIMIT,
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

const LOGIN_COOKIE = '__Host-kairo_console_login'
const CONSOLE_PROFILE_ID = 'console'
const CONSOLE_SESSION_TTL_SECONDS = 12 * 60 * 60
const LOGIN_COOKIE_TTL_SECONDS = 10 * 60
// A step-up TOTP must have been entered inside this window; advanceTotpStep also makes it one-use.
export const STEP_UP_WINDOW_MS = 5 * 60_000
const MAX_ACTION_BODY_BYTES = 8 * 1024
// Client-side routes that all answer with the same shell; anything else under /admin stays a 404.
const CONSOLE_PAGES = [
  '/admin',
  '/admin/next',
  '/admin/status',
  '/admin/inbox',
  '/admin/board',
  '/admin/work',
  '/admin/bots',
  '/admin/bot',
  '/admin/automations',
  '/admin/insights',
  '/admin/usage',
  '/admin/delivery',
  '/admin/limits',
  '/admin/people',
  '/admin/alerts',
  '/admin/page-insight',
  '/admin/hosts',
  '/admin/connectors',
  '/admin/deliveries',
  '/admin/artifacts',
  '/admin/audit',
  '/admin/account',
  '/admin/appearance'
] as const
// oxlint-disable-next-line no-control-regex -- control characters are exactly what this content check rejects.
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
  // Absent, open pages refresh on their own timer only.
  notifier?: DeliveryNotifier
  shutdown?: AbortSignal
  // Absent, the console only shows and never asks a host to do anything.
  answers?: ConsoleAnswers
  chats?: ConsoleChatRelay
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

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

export function createConsoleRoutes(
  deps: ConsoleDeps
): Hono<{ Variables: { consoleSession: ConsoleSession } }> {
  const { db, logger, config } = deps
  const now = deps.now ?? (() => Date.now())
  const assets = loadConsoleAssets()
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
    for (const [name, value] of Object.entries(CONSOLE_HEADERS)) {
      c.header(name, value)
    }
    await next()
    for (const [name, value] of Object.entries(CONSOLE_HEADERS)) {
      c.header(name, value)
    }
  }

  // Bound to the session row rather than the rotating cookie, so a used token's replacement does
  // not invalidate the CSRF value already rendered in the page.
  const consoleCsrf = (sessionId: string): string =>
    createHmac('sha256', pageSecret)
      .update(`kairo-console-csrf/v1\n${sessionId}`)
      .digest('base64url')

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
    const raw = cookieValue(c.req.header('cookie'), LOGIN_COOKIE)
    if (!raw) {
      return null
    }
    const separator = raw.lastIndexOf('.')
    if (separator <= 0) {
      return null
    }
    const payload = raw.slice(0, separator)
    const presented = raw.slice(separator + 1)
    const expected = createHmac('sha256', pageSecret)
      .update(`kairo-console-login/v1\n${payload}`)
      .digest('base64url')
    if (!safeEqual(presented, expected)) {
      return null
    }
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
    if (c.req.path.startsWith('/admin/api/')) {
      return json(c, 401, { error: 'unauthorized' })
    }
    return c.redirect('/admin/login', 302)
  }

  const requireSession: MiddlewareHandler<{
    Variables: { consoleSession: ConsoleSession }
  }> = async (c, next) => {
    const presented = cookieValue(c.req.header('cookie'), CONSOLE_COOKIE)
    if (!presented) {
      return unauthorized(c)
    }
    const nextToken = randomToken()
    const used = await consumeConsoleSession(db, {
      presentedTokenHash: sha256(presented),
      nextTokenHash: sha256(nextToken),
      maxAgeSeconds: CONSOLE_SESSION_TTL_SECONDS,
      rotateAfterMs: config.console.tokenRotateAfterMs,
      graceMs: CONSOLE_TOKEN_GRACE_MS
    })
    if (!used) {
      return unauthorized(c)
    }
    // Only a scheduled rotation replaces the cookie; parallel requests keep the one they have.
    if (used.rotated) {
      c.header('Set-Cookie', consoleCookie(nextToken), { append: true })
    }
    c.set('consoleSession', used.session)
    await next()
  }

  // Deployment-wide data has no owning account, so it is gated on the configured operator list.
  // An empty list fails closed rather than treating every signed-in account as an operator.
  const requireOperator: MiddlewareHandler<{
    Variables: { consoleSession: ConsoleSession }
  }> = async (c, next) => {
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
    if (
      !origin ||
      origin !== config.publicBaseUrl ||
      !presented ||
      !safeEqual(presented, expected)
    ) {
      // The rejection is the only write; the requested action does not run.
      await audit({ accountId: session.accountId, kind: 'console_csrf_rejected' })
      return json(c, 403, { error: 'csrf' })
    }
    await next()
  }

  const readActionFields = async (c: Context): Promise<Record<string, string>> => {
    const contentType = c.req.header('content-type') ?? ''
    const body: unknown = contentType.includes('application/json')
      ? await c.req.json().catch(() => null)
      : await c.req.parseBody().catch(() => null)
    const record = asRecord(body)
    const fields: Record<string, string> = {}
    for (const [key, value] of Object.entries(record)) {
      if (typeof value === 'string') {
        fields[key] = value
      } else if (Array.isArray(value) && typeof value[0] === 'string') {
        fields[key] = value[0]
      }
    }
    return fields
  }

  // Returns a refusal response, or null after consuming a fresh TOTP step.
  const requireStepUp = async (
    c: Context,
    accountId: string,
    code: string | undefined
  ): Promise<Response | null> => {
    if (!code) {
      return json(c, 403, { error: 'step_up_required' })
    }
    const account = await findAccountById(db, accountId)
    if (!account || account.disabledAt) {
      return json(c, 401, { error: 'unauthorized' })
    }
    let secret: string
    try {
      secret = openSecretText(deps.encryptionKey, account.totpSecret)
    } catch (caught) {
      if (!(caught instanceof SecretBoxError)) {
        throw caught
      }
      logger.error('console TOTP secret could not be decrypted', { accountId })
      return json(c, 403, { error: 'step_up_invalid' })
    }
    const matched = verifyTotpStep(secret, code, now())
    if (matched === null) {
      return json(c, 403, { error: 'step_up_invalid' })
    }
    const stepStartedAt = matched * TOTP_STEP_SECONDS * 1000
    if (now() - stepStartedAt > STEP_UP_WINDOW_MS) {
      return json(c, 403, { error: 'step_up_invalid' })
    }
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
    if (!login) {
      return html(c, 400, renderConsoleError(assets, 'This sign-in expired. Start again.'))
    }
    if (c.req.query('error')) {
      c.header('Set-Cookie', `${LOGIN_COOKIE}=; Path=/; Max-Age=0; Secure`, { append: true })
      return html(c, 400, renderConsoleError(assets, 'Sign-in was not approved.'))
    }
    const code = c.req.query('code') ?? ''
    const state = c.req.query('state') ?? ''
    if (!code || !safeEqual(state, login.state)) {
      return html(c, 400, renderConsoleError(assets, 'This sign-in could not be verified.'))
    }

    const redemption: AuthorizationRedemptionInput = {
      code,
      codeVerifier: login.verifier,
      nonce: login.nonce,
      redirectUri: callbackUrl,
      state,
      localProfileId: CONSOLE_PROFILE_ID
    }
    const redeemed = await redeemAuthorizationCode({ db, now }, redemption, [CONSOLE_CLIENT_ID])
    if (!redeemed.ok) {
      return html(
        c,
        redeemed.status === 403 ? 403 : 400,
        renderConsoleError(assets, 'Sign-in could not be completed.')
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

  const shell = async (c: Context): Promise<Response> => {
    const session = c.get('consoleSession')
    const team = await teamOf(db, session.accountId, config.auth)
    return html(
      c,
      200,
      renderConsoleShell({
        assets,
        session: { email: session.email, displayName: session.displayName, team: team.name },
        csrfToken: consoleCsrf(session.id),
        operator: isOperator(session)
      })
    )
  }

  const artifactsBaseUrl = (config.artifacts.publicUrl ?? config.publicBaseUrl).replace(/\/+$/, '')

  const artifactsBody = async (accountId: string) => {
    const [artifacts, summary] = await Promise.all([
      listConsoleArtifacts(db, accountId),
      summarizeArtifacts(db, accountId)
    ])
    return {
      limit: ARTIFACT_LIMIT,
      summary,
      artifacts: artifacts.map((artifact) => ({
        ...artifact,
        publicUrl: `${artifactsBaseUrl}/a/${encodeURIComponent(artifact.slug)}`
      }))
    }
  }

  // ---- actions ---------------------------------------------------------------------------

  const deleteArtifact = async (c: Context): Promise<Response> => {
    const session = c.get('consoleSession')
    const slug = c.req.param('slug') ?? ''
    if (!isArtifactSlug(slug)) {
      return json(c, 404, { error: 'artifact_not_found' })
    }
    // Authorise the target first: a stale slug must not consume the operator's TOTP step.
    if (!(await liveArtifactExists(db, session.accountId, slug))) {
      return json(c, 404, { error: 'artifact_not_found' })
    }
    const fields = await readActionFields(c)
    const refusal = await requireStepUp(c, session.accountId, fields.totp)
    if (refusal) {
      return refusal
    }

    const deleted = await db.withTransaction(async (tx) => {
      const id = await markArtifactDeleted(tx, session.accountId, slug)
      if (id === null) {
        return false
      }
      await insertAuditEvent(tx, { accountId: session.accountId, kind: 'console_artifact_deleted' })
      return true
    })
    if (!deleted) {
      return json(c, 404, { error: 'artifact_not_found' })
    }
    if (deps.blobs) {
      // Never log the slug: it is the public link.
      await deps.blobs
        .removeArtifact({ accountId: session.accountId, slug })
        .catch((caught: unknown) =>
          logger.warn('console artifact blobs not removed', errorFields(caught))
        )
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
    if (refusal) {
      return refusal
    }

    const revoked = await db.withTransaction(async (tx) => {
      if (!(await revokeMachine(tx, session.accountId, machineId))) {
        return false
      }
      await insertAuditEvent(tx, {
        accountId: session.accountId,
        machineId,
        kind: 'console_machine_revoked'
      })
      return true
    })
    if (!revoked) {
      return json(c, 404, { error: 'machine_not_found' })
    }
    return json(c, 200, { revoked: true, machineId })
  }

  // ---- routes ----------------------------------------------------------------------------

  router.use('/admin', consoleHeaders)
  router.use('/admin/*', consoleHeaders)

  router.get('/admin/login', startSignIn)
  router.get('/admin/sign-in', startSignIn)
  router.get('/admin/callback', callback)
  router.get('/admin/assets/:name', (c) => {
    const asset = assets.files.get(c.req.param('name'))
    if (!asset) {
      return c.notFound()
    }
    noStore(c)
    return c.body(asset.body, 200, { 'Content-Type': asset.contentType })
  })

  router.post('/admin/sign-out', requireSession, csrfGuard, signOut)
  for (const path of CONSOLE_PAGES) {
    router.get(path, requireSession, shell)
  }

  router.get('/admin/api/hosts', requireSession, async (c) =>
    json(c, 200, { limit: HOST_LIMIT, hosts: await listHosts(db, accountIdOf(c)) })
  )
  router.get('/admin/api/bots', requireSession, async (c) =>
    json(c, 200, {
      source: 'hello-snapshot',
      note: "Copies from each host's last hello; the host owns the live bots and rules.",
      bots: await listBots(db, accountIdOf(c)),
      triggers: await listTriggers(db, accountIdOf(c))
    })
  )
  router.get('/admin/api/work', requireSession, async (c) =>
    json(c, 200, {
      limit: WORK_ROW_LIMIT,
      hosts: await listReportingHosts(db, accountIdOf(c)),
      records: await listWork(db, deps.encryptionKey, accountIdOf(c))
    })
  )
  const live = consoleLiveStream({ db, notifier: deps.notifier, shutdown: deps.shutdown })
  router.get('/admin/api/live', requireSession, (c) => {
    noStore(c)
    return live(c, c.get('consoleSession'))
  })
  router.get('/admin/api/github', requireSession, async (c) =>
    json(c, 200, {
      links: await listGitHubLinks(db, accountIdOf(c)),
      installations: await listGitHubInstallations(db, accountIdOf(c))
    })
  )
  router.get('/admin/api/deliveries', requireSession, async (c) =>
    json(c, 200, {
      limit: DELIVERY_OUTCOME_LIMIT,
      machines: await listDeliveryBacklog(db, accountIdOf(c)),
      recent: await listDeliveryOutcomes(db, accountIdOf(c))
    })
  )
  router.get('/admin/api/artifacts', requireSession, async (c) =>
    json(c, 200, await artifactsBody(accountIdOf(c)))
  )
  router.get('/admin/api/audit', requireSession, async (c) =>
    json(c, 200, { limit: AUDIT_LIMIT, events: await listAuditRows(db, accountIdOf(c)) })
  )
  router.get('/admin/api/readiness', requireSession, requireOperator, async (c) =>
    json(c, 200, {
      expectedMigration: deps.expectedMigration,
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

  if (deps.answers !== undefined) {
    if (deps.chats !== undefined) {
      const chat = consoleChatStream({
        db,
        encryptionKey: deps.encryptionKey,
        relay: deps.chats,
        answers: deps.answers,
        shutdown: deps.shutdown,
        now
      })
      router.get('/admin/api/chat', requireSession, (c) => {
        noStore(c)
        return chat(c, c.get('consoleSession'))
      })
    }
    router.route(
      '/',
      createConsoleActionRoutes({
        db,
        encryptionKey: deps.encryptionKey,
        answers: deps.answers,
        requireSession,
        csrfGuard,
        requireStepUp,
        shutdown: deps.shutdown,
        now
      })
    )
  }

  router.onError((caught, c) => {
    logger.error('console request failed', {
      path: c.req.path,
      ...errorFields(caught)
    })
    if (c.req.path.startsWith('/admin/api/')) {
      return json(c, 500, { error: 'internal' })
    }
    return html(c, 500, renderConsoleError(assets, 'Something went wrong.'))
  })

  return router
}
