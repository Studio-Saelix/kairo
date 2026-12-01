import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { Hono, type Context } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { z } from 'zod'
import {
  ConnectorConnectRedeemRequestSchema,
  ConnectorConnectStartRequestSchema,
  GITHUB_ID_PATTERN,
  GITHUB_LOGIN_PATTERN,
  type ConnectorConnectInstallOutcome
} from '@orca-cloud/connector-contract'
import type { BearerIdentity } from '../auth/jwt.js'
import type { Config } from '../config.js'
import type { Database } from '../db/pool.js'
import { AUTH_PAGE_HEADERS, renderErrorPage } from '../identity/authorize-page.js'
import { insertAuditEvent } from '../identity/identity-store.js'
import { errorFields, type Logger } from '../logger.js'
import { createGitHubApi, type GitHubApi, type GitHubInstallation, type GitHubUser } from './github-api.js'
import {
  claimTripByState,
  completeTrip,
  findTripForStart,
  insertPendingTrip,
  loadAppBotUserId,
  loadLinks,
  redeemTrip,
  setDefaultBot,
  setTripState,
  storeAppBotUserId,
  unlinkGitHub
} from './github-store.js'

export const GITHUB_TRIP_TTL_MS = 10 * 60_000
export const GITHUB_STATE_COOKIE = '__Host-kairo_github_state'
const GITHUB_CALLBACK_PATH = '/oauth/github/callback'
const TRIP_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export type GitHubServiceDeps = Readonly<{
  db: Database
  logger: Logger
  config: Config['github']
  publicBaseUrl: string
  api?: GitHubApi
  fetch?: typeof fetch
  now?: () => number
}>

export type ConnectorVariables = { connector: BearerIdentity & { mid: string } }
type GitHubContext = Context<{ Variables: ConnectorVariables }>

const DefaultBotBody = z.object({
  v: z.literal(1),
  botId: z.string().min(1).nullable(),
  userId: z.string().regex(GITHUB_ID_PATTERN).optional()
})

const AppSlug = 'kairo-connect'

const sha256 = (value: string): Buffer => createHash('sha256').update(value).digest()
const newSecret = (): string => randomBytes(32).toString('base64url')

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

// The install answer the connect UI reads. A target the sign-in cannot reach is needs_admin; with
// no target named, GitHub's install page leaves an organization's approval outstanding, so requested.
export function decideInstall(
  installations: readonly GitHubInstallation[],
  addAccess: { workspace?: string } | null,
  login: string
): ConnectorConnectInstallOutcome {
  const target = addAccess?.workspace?.toLowerCase()
  if (!target) return installations.length > 0 ? 'installed' : addAccess ? 'requested' : 'none'
  if (installations.some((entry) => entry.accountLogin.toLowerCase() === target)) return 'installed'
  return target === login.toLowerCase() ? 'none' : 'needs_admin'
}

function htmlError(c: GitHubContext, message: string, status: 400 | 404 = 400): Response {
  for (const [name, value] of Object.entries(AUTH_PAGE_HEADERS)) c.header(name, value)
  return c.html(renderErrorPage(message), status)
}

function clearStateCookie(c: GitHubContext): void {
  deleteCookie(c, GITHUB_STATE_COOKIE, { path: '/', secure: true })
}

export function createGitHubHandlers(deps: GitHubServiceDeps): Readonly<{
  connect: (c: GitHubContext) => Promise<Response>
  start: (c: GitHubContext) => Promise<Response>
  callback: (c: GitHubContext) => Promise<Response>
  redeem: (c: GitHubContext) => Promise<Response>
  state: (c: GitHubContext) => Promise<Response>
  unlink: (c: GitHubContext) => Promise<Response>
  defaultBot: (c: GitHubContext) => Promise<Response>
  users: (c: GitHubContext) => Promise<Response>
}> {
  const { db, logger, config, publicBaseUrl } = deps
  const now = deps.now ?? (() => Date.now())
  const api = deps.api ?? createGitHubApi(config, deps.fetch ?? fetch)
  const redirectUri = new URL(GITHUB_CALLBACK_PATH, publicBaseUrl).toString()
  const appSlug = config.appSlug ?? AppSlug
  let appBotUserId: string | null | undefined

  const audit = async (event: {
    accountId: string | null
    machineId?: string | null
    kind: string
    detail: Record<string, unknown>
  }): Promise<void> => {
    try {
      await insertAuditEvent(db, event)
    } catch (caught) {
      logger.warn('github audit write failed', { kind: event.kind, ...errorFields(caught) })
    }
  }

  const identity = (c: GitHubContext): { sub: string; mid: string } => {
    const { sub, mid } = c.get('connector')
    return { sub, mid }
  }

  const invalid = (c: GitHubContext): Response => c.json({ error: 'invalid_request' }, 400)
  const notLinked = (c: GitHubContext): Response => c.json({ error: 'not_linked' }, 404)
  const unavailable = (c: GitHubContext): Response => c.json({ error: 'github_unavailable' }, 502)

  const resolveAppBotUserId = async (): Promise<string | null> => {
    if (appBotUserId !== undefined) return appBotUserId
    const stored = await loadAppBotUserId(db)
    if (stored) {
      appBotUserId = stored
      return stored
    }
    try {
      const resolved = await api.getAppBotUserId(appSlug)
      await storeAppBotUserId(db, resolved)
      appBotUserId = resolved
      return resolved
    } catch (caught) {
      appBotUserId = null
      logger.warn('github app bot account unresolved', errorFields(caught))
      return null
    }
  }

  const authorizeUrl = (state: string): string => {
    const url = new URL('/login/oauth/authorize', config.oauthBaseUrl)
    if (config.clientId) url.searchParams.set('client_id', config.clientId)
    url.searchParams.set('redirect_uri', redirectUri)
    url.searchParams.set('state', state)
    url.searchParams.set('prompt', 'select_account')
    return url.toString()
  }

  const connect = async (c: GitHubContext): Promise<Response> => {
    const { sub, mid } = identity(c)
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return invalid(c)
    }
    const parsed = ConnectorConnectStartRequestSchema.safeParse(body)
    if (!parsed.success) return invalid(c)
    const workspace = parsed.data.addAccess?.workspace
    if (workspace !== undefined && !GITHUB_LOGIN_PATTERN.test(workspace)) return invalid(c)

    const tripId = randomUUID()
    await insertPendingTrip(db, {
      tripId,
      accountId: sub,
      machineId: mid,
      loopbackPort: parsed.data.loopbackPort ?? null,
      loopbackNonce: parsed.data.loopbackNonce ?? null,
      addAccess: parsed.data.addAccess ? { ...parsed.data.addAccess } : null,
      expiresAt: new Date(now() + GITHUB_TRIP_TTL_MS)
    })
    await audit({
      accountId: sub,
      machineId: mid,
      kind: 'github_trip_started',
      detail: { tripId }
    })
    return c.json({
      authorizeUrl: `${publicBaseUrl}/oauth/github/start?trip=${encodeURIComponent(tripId)}`
    })
  }

  const start = async (c: GitHubContext): Promise<Response> => {
    const tripId = c.req.query('trip') ?? ''
    if (!TRIP_ID.test(tripId)) {
      return htmlError(c, 'This GitHub sign-in is not valid or has expired. Start again in Kairo.')
    }
    const trip = await findTripForStart(db, tripId)
    if (!trip) {
      return htmlError(c, 'This GitHub sign-in is not valid or has expired. Start again in Kairo.')
    }
    const state = newSecret()
    if (!(await setTripState(db, trip.tripId, sha256(state)))) {
      return htmlError(c, 'This GitHub sign-in is not valid or has expired. Start again in Kairo.')
    }
    setCookie(c, GITHUB_STATE_COOKIE, state, {
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'Lax',
      maxAge: GITHUB_TRIP_TTL_MS / 1_000
    })
    await audit({
      accountId: trip.accountId,
      machineId: trip.machineId,
      kind: 'github_trip_state',
      detail: { tripId: trip.tripId }
    })
    return c.redirect(authorizeUrl(state), 302)
  }

  const callback = async (c: GitHubContext): Promise<Response> => {
    const code = c.req.query('code') ?? ''
    const state = c.req.query('state') ?? ''
    if (code.length === 0 || state.length === 0) {
      return htmlError(c, 'This GitHub sign-in is not valid or has expired. Start again in Kairo.')
    }
    const cookie = getCookie(c, GITHUB_STATE_COOKIE)
    if (!cookie || !safeEqual(cookie, state)) {
      return htmlError(c, 'This GitHub sign-in is not valid or has expired. Start again in Kairo.')
    }
    const trip = await claimTripByState(db, sha256(state))
    if (!trip) {
      clearStateCookie(c)
      return htmlError(c, 'This GitHub sign-in is not valid or has expired. Start again in Kairo.')
    }

    let user: GitHubUser
    let installations: GitHubInstallation[]
    try {
      // The token lives in this callback only: it is never stored, logged or returned.
      const token = await api.exchangeCode(code, redirectUri)
      user = await api.getUser(token)
      installations = await api.getInstallations(token)
    } catch (caught) {
      clearStateCookie(c)
      logger.warn('github connect callback failed', errorFields(caught))
      await audit({
        accountId: trip.accountId,
        machineId: trip.machineId,
        kind: 'github_trip_refused',
        detail: { tripId: trip.tripId, reason: 'github_failed' }
      })
      return htmlError(c, 'GitHub did not complete this sign-in. Start again in Kairo.')
    }

    const result = newSecret()
    const completed = await completeTrip(db, {
      tripId: trip.tripId,
      codeHash: sha256(result),
      user,
      installations
    })
    clearStateCookie(c)
    if (!completed) {
      return htmlError(c, 'This GitHub sign-in is not valid or has expired. Start again in Kairo.')
    }
    await audit({
      accountId: trip.accountId,
      machineId: trip.machineId,
      kind: 'github_trip_completed',
      detail: {
        tripId: trip.tripId,
        userId: user.id,
        installationIds: installations.map((installation) => installation.installationId)
      }
    })

    if (trip.loopbackPort === null || trip.loopbackNonce === null) {
      return c.redirect(`orca://github/link?t=${result}`, 302)
    }
    return c.redirect(
      `http://127.0.0.1:${trip.loopbackPort}/connector/done?r=${result}&n=${trip.loopbackNonce}`,
      302
    )
  }

  const redeem = async (c: GitHubContext): Promise<Response> => {
    const { sub, mid } = identity(c)
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return invalid(c)
    }
    const parsed = ConnectorConnectRedeemRequestSchema.safeParse(body)
    if (!parsed.success) return invalid(c)
    const redeemed = await redeemTrip(db, {
      codeHash: sha256(parsed.data.result),
      accountId: sub,
      machineId: mid
    })
    if (redeemed.kind === 'wrong_account') return c.json({ error: 'wrong_account' }, 409)
    if (redeemed.kind === 'expired') return c.json({ error: 'expired' }, 409)
    const trip = redeemed.trip
    const user = trip.accountLink
    if (!user) return c.json({ error: 'expired' }, 409)
    await audit({
      accountId: sub,
      machineId: mid,
      kind: 'github_link',
      detail: {
        tripId: trip.tripId,
        userId: user.id,
        installationIds: (trip.installations ?? []).map((entry) => entry.installationId)
      }
    })
    return c.json({
      identity: {
        userId: user.id,
        name: user.name || user.login,
        handle: user.login,
        ...(user.email === null ? {} : { email: user.email })
      },
      install: decideInstall(trip.installations ?? [], trip.addAccess, user.login)
    })
  }

  const state = async (c: GitHubContext): Promise<Response> => {
    const { sub } = identity(c)
    await resolveAppBotUserId()
    const { links, installations } = await loadLinks(db, sub)
    const oldest = links[0]
    const seen = new Set<string>()
    return c.json({
      installUrl: `${config.oauthBaseUrl}/apps/${encodeURIComponent(appSlug)}/installations/new`,
      account: oldest ? { userId: oldest.userId, login: oldest.login } : null,
      accounts: links.map((link) => ({
        userId: link.userId,
        login: link.login,
        installations: [...link.installations],
        defaultBotId: link.defaultBotId
      })),
      installations: installations.flatMap((installation) => {
        if (seen.has(installation.installationId)) return []
        seen.add(installation.installationId)
        return [
          {
            installationId: installation.installationId,
            accountLogin: installation.accountLogin,
            repositories:
              installation.repositories === null
                ? null
                : installation.repositories.map((repository) => ({ fullName: repository.fullName }))
          }
        ]
      }),
      defaultBotId: oldest?.defaultBotId ?? null
    })
  }

  const unlink = async (c: GitHubContext): Promise<Response> => {
    const { sub, mid } = identity(c)
    const userId = c.req.query('userId')
    if (userId !== undefined && !GITHUB_ID_PATTERN.test(userId)) return invalid(c)
    const removed = await unlinkGitHub(db, sub, userId ?? null)
    if (removed === null) return notLinked(c)
    await audit({
      accountId: sub,
      machineId: mid,
      kind: 'github_unlink',
      detail: { userId: removed }
    })
    return c.body(null, 204)
  }

  const defaultBot = async (c: GitHubContext): Promise<Response> => {
    const { sub, mid } = identity(c)
    let body: unknown
    try {
      body = await c.req.json()
    } catch {
      return invalid(c)
    }
    const parsed = DefaultBotBody.safeParse(body)
    if (!parsed.success) return invalid(c)
    const updated = await setDefaultBot(db, sub, parsed.data.userId ?? null, parsed.data.botId)
    if (!updated) return notLinked(c)
    await audit({
      accountId: sub,
      machineId: mid,
      kind: 'github_default_bot',
      detail: { userId: parsed.data.userId ?? null }
    })
    return c.body(null, 204)
  }

  const users = async (c: GitHubContext): Promise<Response> => {
    const query = c.req.query('q') ?? ''
    // A malformed login never reaches GitHub: no API call, no rate-limit spend.
    if (!GITHUB_LOGIN_PATTERN.test(query)) return invalid(c)
    try {
      const hits = await api.searchUsers(query)
      const members = hits
        .filter((hit) => hit.login.toLowerCase() === query.toLowerCase())
        .map((hit) => ({ id: hit.id, name: hit.login }))
      return c.json({ members, complete: true })
    } catch (caught) {
      logger.warn('github user search failed', errorFields(caught))
      return unavailable(c)
    }
  }

  return { connect, start, callback, redeem, state, unlink, defaultBot, users }
}
