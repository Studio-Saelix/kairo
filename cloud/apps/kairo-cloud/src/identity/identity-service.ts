import { createHash, timingSafeEqual } from 'node:crypto'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import type { Config } from '../config.js'
import type { Database } from '../db/pool.js'
import {
  SecretBoxError,
  openSecretText,
  sealSecret,
  decodeEncryptionKey
} from '../auth/secret-box.js'
import { verifyPassword } from '../auth/password.js'
import { FailureBackoff, Semaphore, SemaphoreBusyError } from '../auth/rate-limit.js'
import { verifyTotpStep } from '../auth/totp.js'
import { BearerError, verifyBearer } from '../auth/jwt.js'
import {
  ACCESS_AUDIENCE,
  CONNECTOR_AUDIENCE,
  CONNECTOR_PURPOSE,
  SESSION_PURPOSE,
  publicJwks,
  signJwt,
  type SigningKeys
} from '../auth/signing-keys.js'
import type { Logger } from '../logger.js'
import { canonicalAuthorizeFields, parseAuthorizeRequest, type AuthorizeRequest } from './authorize-request.js'
import {
  AUTH_PAGE_HEADERS,
  renderErrorPage,
  renderSignInPage,
  shortUserCode
} from './authorize-page.js'
import { createRequestToken, derivePageSecret, verifyRequestToken } from './request-token.js'
import { isHostProof, verifyHostProof, type HostProof } from './host-proof.js'
import { clientIpFrom } from './client-ip.js'
import {
  advanceTotpStep,
  consumeAuthCode,
  consumeHostProofNonce,
  countLiveHostKeys,
  countLiveMachines,
  createSessionFamily,
  findAccountByEmail,
  findAccountById,
  findLiveRefreshForAccount,
  findSessionForFamily,
  insertAuditEvent,
  insertAuthCode,
  insertHostKey,
  insertMachine,
  insertRefreshToken,
  liveHostKeys,
  loadRefreshTokenById,
  loadRefreshTokenForUpdate,
  lockAccount,
  lockMachine,
  markAccountLogin,
  markGraceReplayed,
  markRefreshUsed,
  revokeFamily,
  revokeHostKeysForMachine,
  setRefreshSuccessor,
  touchHostKey,
  touchMachine,
  touchSession,
  updateDisplayName,
  type AccountRow
} from './identity-store.js'

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60
export const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60
export const AUTH_CODE_TTL_MS = 60_000
export const REFRESH_REUSE_GRACE_MS = 60_000
export const HOST_PROOF_NONCE_TTL_SECONDS = 15 * 60
export const HOST_KEY_RESET_WINDOW_MS = 10 * 60_000
export const MAX_HOST_KEYS_PER_ACCOUNT = 20
export const MAX_MACHINES_PER_ACCOUNT = 20
export const MAX_JSON_BODY_BYTES = 64 * 1024
export const MAX_FORM_BODY_BYTES = 8 * 1024
export const MAX_PASSWORD_LENGTH = 1024
export const MAX_TOTP_LENGTH = 16
export const MAX_EMAIL_LENGTH = 320
const SIGN_IN_PAGE_TTL_MS = 10 * 60_000

// A real scrypt hash of a random value, so an unknown account costs one hash like a known one.
const DUMMY_PASSWORD_HASH =
  'scrypt$32768$8$1$64$LgMVakGZhNEdqd/CMOGX3w==$Ps8rCt5BOI3n3QilH85bp22f2IjH+U6OsFkxzYqNfxK2E4h20X9WtCV9TSNU2D7grdA2WyNSyMQg+iGQ7qU0RA=='

const CONTROL = /[\u0000-\u001f\u007f]/
const CONTROL_GLOBAL = /[\u0000-\u001f\u007f]/g
const AUTH_COOKIE = '__Host-kairo_auth'

export type IdentityDeps = Readonly<{
  db: Database
  logger: Logger
  config: Config
  keys: SigningKeys
  encryptionKey: Buffer
  now?: () => number
  maxHostKeysPerAccount?: number
  maxMachinesPerAccount?: number
  backoff?: FailureBackoff
}>

const SessionBody = z.object({
  code: z.string().min(1).max(512),
  codeVerifier: z.string().min(1).max(512),
  nonce: z.string().min(1).max(512),
  redirectUri: z.string().min(1).max(2048),
  state: z.string().min(1).max(512),
  localProfileId: z.string().min(1).max(256)
})

const RefreshBody = z.object({ refreshToken: z.string().min(1).max(512) })
const ProfileBody = z.object({
  orgId: z.string().min(1).max(128).optional(),
  name: z.string().max(200).optional(),
  refreshToken: z.string().min(1).max(512)
})
const OrgBody = z.object({ orgId: z.string().min(1).max(128) })
const ConnectorBody = z.object({
  machineId: z
    .string()
    .min(1)
    .max(200)
    .refine((value) => !CONTROL.test(value), 'machine id contains control characters'),
  hostKey: z.unknown().optional()
})

const randomToken = (): string => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')
const sha256 = (value: string | Buffer): Buffer => createHash('sha256').update(value).digest()
const pkceChallenge = (verifier: string): string => sha256(verifier).toString('base64url')

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

export type AuthorizationRedemptionInput = Readonly<{
  code: string
  codeVerifier: string
  nonce: string
  redirectUri: string
  state: string
  localProfileId: string
}>

export type AuthorizationRedemption =
  | { ok: true; account: AccountRow; clientId: string }
  | { ok: false; status: number; code: string }

// Shared by POST /v1/desktop/auth/session and the console callback. The code is consumed first, so
// a mismatch burns it rather than leaving it redeemable. The caller must name the client it is
// redeeming for: the allowlist alone would let a console code become a desktop refresh token.
export async function redeemAuthorizationCode(
  deps: Readonly<{ db: Database; now: () => number }>,
  input: AuthorizationRedemptionInput,
  expectedClientId: string
): Promise<AuthorizationRedemption> {
  const consumed = await consumeAuthCode(deps.db, sha256(input.code))
  if (!consumed) return { ok: false, status: 400, code: 'invalid_grant' }
  // The row is the source of truth for the client; every mismatch is one indistinguishable error.
  if (
    consumed.clientId !== expectedClientId ||
    !safeEqual(pkceChallenge(input.codeVerifier), consumed.codeChallenge) ||
    consumed.redirectUri !== input.redirectUri ||
    consumed.state !== input.state ||
    consumed.nonce !== input.nonce ||
    consumed.localProfileId !== input.localProfileId
  ) {
    return { ok: false, status: 400, code: 'invalid_grant' }
  }

  const account = await findAccountById(deps.db, consumed.accountId)
  if (!account || account.disabledAt) return { ok: false, status: 403, code: 'account_disabled' }
  return { ok: true, account, clientId: consumed.clientId }
}

function sessionFlags(now: number) {
  return {
    flags: { 'connector.hostKey': true },
    refreshedAt: now
  }
}

function cloudSummary(account: AccountRow, config: Config) {
  // Single-profile v1: the account is the profile, so both ids are the same stable value.
  return {
    cloudProfileId: account.id,
    userId: account.id,
    email: account.email,
    ...(account.displayName ? { displayName: account.displayName } : {}),
    activeOrgId: config.auth.organizationId,
    activeOrgName: config.auth.organizationName,
    linkedAt: account.createdAt.getTime()
  }
}

type SessionPayload = Readonly<{
  accessToken: string
  refreshToken: string
  expiresAt: number
  cloud: ReturnType<typeof cloudSummary>
  organizations: readonly unknown[]
  capabilities: ReturnType<typeof sessionFlags>
}>

export function createIdentityRoutes(deps: IdentityDeps): Hono {
  const { db, logger, config, keys } = deps
  const now = deps.now ?? (() => Date.now())
  const pageSecret = derivePageSecret(config.session.signingKey)
  const issuer = config.publicBaseUrl
  const backoff =
    deps.backoff ??
    new FailureBackoff({ threshold: 5, baseDelayMs: 30_000, maxDelayMs: 15 * 60_000, now })
  const scryptSemaphore = new Semaphore(2, { maxQueue: 64, timeoutMs: 5_000 })
  const maxHostKeys = deps.maxHostKeysPerAccount ?? MAX_HOST_KEYS_PER_ACCOUNT
  const maxMachines = deps.maxMachinesPerAccount ?? MAX_MACHINES_PER_ACCOUNT
  let dummyHash: Promise<string> | null = null

  const router = new Hono()

  const noStore = (c: Context): void => {
    c.header('Cache-Control', 'no-store')
    c.header('Pragma', 'no-cache')
  }

  const json = (c: Context, status: number, body: unknown): Response => {
    noStore(c)
    return c.json(body, status as 200)
  }

  const error = (c: Context, status: number, code: string, extra?: Record<string, unknown>): Response =>
    json(c, status, { error: code, ...extra })

  const html = (c: Context, status: number, body: string, headers?: Record<string, string>): Response => {
    for (const [name, value] of Object.entries({ ...AUTH_PAGE_HEADERS, ...headers })) {
      c.header(name, value)
    }
    return c.html(body, status as 200)
  }

  const payloadTooLarge = (c: Context): Response => error(c, 413, 'payload_too_large')

  // A Content-Length pre-check rejects an announced oversized body before it is read; the
  // streaming bodyLimit covers chunked requests and a missing or bogus header.
  const limitedBody = (maxSize: number) => {
    const streamingCap = bodyLimit({ maxSize, onError: payloadTooLarge })
    return async (c: Context, next: () => Promise<void>): Promise<Response | void> => {
      const header = c.req.header('content-length')
      if (header !== undefined) {
        const length = Number(header)
        if (!Number.isSafeInteger(length) || length < 0 || length > maxSize) {
          return payloadTooLarge(c)
        }
      }
      return streamingCap(c, next)
    }
  }
  const jsonBody = limitedBody(MAX_JSON_BODY_BYTES)
  const formBody = limitedBody(MAX_FORM_BODY_BYTES)

  const readJson = async (c: Context): Promise<unknown> => {
    try {
      return await c.req.json()
    } catch {
      throw new InvalidRequest()
    }
  }

  const issueAccessToken = async (accountId: string) => {
    const token = await signJwt(keys, {
      audience: ACCESS_AUDIENCE,
      purpose: SESSION_PURPOSE,
      subject: accountId,
      issuer,
      expiresInSeconds: ACCESS_TOKEN_TTL_SECONDS,
      now: now()
    })
    return token
  }

  const buildSession = async (input: {
    account: AccountRow
    refreshToken: string
    access: { token: string; expiresAt: number }
  }): Promise<SessionPayload> => ({
    accessToken: input.access.token,
    refreshToken: input.refreshToken,
    expiresAt: input.access.expiresAt,
    cloud: cloudSummary(input.account, config),
    organizations: [],
    capabilities: sessionFlags(now())
  })

  const sessionAuth = async (
    c: Context
  ): Promise<
    | { ok: true; sub: string; familyId: string; createdAt: Date }
    | { ok: false; response: Response }
  > => {
    try {
      const identity = await verifyBearer(
        db,
        keys,
        c.req.header('authorization'),
        'session',
        issuer,
        now()
      )
      if (!identity.sessionFamilyId || !identity.sessionCreatedAt) {
        return { ok: false, response: error(c, 401, 'invalid_token') }
      }
      return {
        ok: true,
        sub: identity.sub,
        familyId: identity.sessionFamilyId,
        createdAt: identity.sessionCreatedAt
      }
    } catch (caught) {
      if (caught instanceof BearerError) {
        return { ok: false, response: error(c, caught.status, caught.code) }
      }
      throw caught
    }
  }

  const clientIp = (c: Context): string | null => {
    const incoming = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)
      ?.incoming
    return clientIpFrom(
      c.req.header('x-forwarded-for'),
      incoming?.socket?.remoteAddress,
      config.auth.trustedProxyHops
    )
  }

  const backoffKeysFor = (email: string, ip: string | null): string[] => {
    const keys = [`email:${email.toLowerCase()}`]
    // With no trusted proxy, every caller shares the proxy's socket address; an IP bucket then
    // locks out unrelated users instead of isolating an attacker.
    if (config.auth.trustedProxyHops > 0) keys.push(`ip:${ip ?? 'unknown'}`)
    return keys
  }

  const authCookieValue = (accountId: string, expiresAt: number): string => {
    const fingerprint = createHash('sha256')
      .update(`${accountId}\n${expiresAt}`)
      .update(pageSecret)
      .digest('base64url')
    return `${accountId}.${expiresAt}.${fingerprint}`
  }

  const readAuthCookie = (c: Context): string | null => {
    const header = c.req.header('cookie')
    if (!header) return null
    const part = header
      .split(';')
      .map((value) => value.trim())
      .find((value) => value.startsWith(`${AUTH_COOKIE}=`))
    if (!part) return null
    let raw: string
    try {
      raw = decodeURIComponent(part.slice(AUTH_COOKIE.length + 1))
    } catch {
      return null
    }
    const [accountId, expiresAtRaw, fingerprint] = raw.split('.')
    if (!accountId || !expiresAtRaw || !fingerprint) return null
    const expiresAt = Number(expiresAtRaw)
    if (!Number.isSafeInteger(expiresAt) || expiresAt < now()) return null
    return safeEqual(fingerprint, authCookieValue(accountId, expiresAt).split('.')[2] ?? '')
      ? accountId
      : null
  }

  const redirectDenied = (c: Context, request: AuthorizeRequest): Response => {
    const target = new URL(request.redirectUri)
    target.searchParams.set('error', 'access_denied')
    target.searchParams.set('state', request.state)
    noStore(c)
    return c.redirect(target.toString(), 302)
  }

  // ---- authorize -------------------------------------------------------------------------

  router.get('/v1/desktop/auth/authorize', async (c) => {
    const parsed = parseAuthorizeRequest(new URL(c.req.url).searchParams, config)
    if (!parsed.ok) return html(c, 400, renderErrorPage(parsed.message))
    const request = parsed.value
    const userCode = shortUserCode(`${request.state}\n${request.nonce}\n${request.localProfileId}`)
    const csrf = createRequestToken(
      pageSecret,
      canonicalAuthorizeFields(request),
      now() + SIGN_IN_PAGE_TTL_MS
    )
    let email: string | undefined
    const cookieAccount = readAuthCookie(c)
    if (cookieAccount) {
      const account = await findAccountById(db, cookieAccount)
      if (account && !account.disabledAt) email = account.email
    }
    return html(
      c,
      200,
      renderSignInPage({ request, userCode, csrf, ...(email ? { email } : {}) })
    )
  })

  router.post('/v1/desktop/auth/authorize', formBody, async (c) => {
    let body: Record<string, string | undefined>
    try {
      body = formRecord(await c.req.parseBody())
    } catch {
      return html(c, 400, renderErrorPage('The sign-in form could not be read.'))
    }

    const parsed = parseAuthorizeRequest(body, config)
    if (!parsed.ok) return html(c, 400, renderErrorPage(parsed.message))
    const request = parsed.value
    const fields = canonicalAuthorizeFields(request)
    const userCode = shortUserCode(`${request.state}\n${request.nonce}\n${request.localProfileId}`)
    const csrf = createRequestToken(pageSecret, fields, now() + SIGN_IN_PAGE_TTL_MS)

    if (!verifyRequestToken(pageSecret, body.csrf, fields, now())) {
      return html(c, 400, renderErrorPage('This sign-in page expired. Start again from Kairo.'))
    }
    if (body.decision === 'deny') {
      await safeAudit(db, logger, { accountId: null, kind: 'sign_in_denied' })
      return redirectDenied(c, request)
    }
    if (body.decision !== 'approve') {
      return html(c, 400, renderErrorPage('This sign-in request is not valid.'))
    }

    const email = (body.email ?? '').trim()
    const password = body.password ?? ''
    const totp = (body.totp ?? '').trim()
    if (!email || !password || !totp) {
      return html(
        c,
        400,
        renderSignInPage({ request, userCode, csrf, error: 'Email, password and code are required.' })
      )
    }
    // Cap the fields before scrypt sees them; the form body itself is already size-limited.
    if (email.length > MAX_EMAIL_LENGTH || password.length > MAX_PASSWORD_LENGTH || totp.length > MAX_TOTP_LENGTH) {
      return html(c, 400, renderErrorPage('The sign-in form is not valid.'))
    }

    const ip = clientIp(c)
    const backoffKeys = backoffKeysFor(email, ip)
    const waitMs = Math.max(...backoffKeys.map((key) => backoff.retryAfterMs(key)))
    if (waitMs > 0) {
      const seconds = Math.ceil(waitMs / 1000)
      return html(
        c,
        429,
        renderSignInPage({
          request,
          userCode,
          csrf,
          email,
          error: `Too many attempts. Try again in ${seconds} second${seconds === 1 ? '' : 's'}.`
        }),
        { 'Retry-After': String(seconds) }
      )
    }

    const account = await findAccountByEmail(db, email)
    const stored = account?.passwordHash ?? DUMMY_PASSWORD_HASH
    let verified: boolean
    try {
      verified = await scryptSemaphore.run(() => verifyPassword(password, stored))
    } catch (caught) {
      if (!(caught instanceof SemaphoreBusyError)) throw caught
      logger.warn('scrypt queue saturated', { reason: caught.message })
      return html(
        c,
        503,
        renderErrorPage('Sign-in is busy. Try again shortly.'),
        { 'Retry-After': '5' }
      )
    }
    if (!account || !verified) {
      for (const key of backoffKeys) backoff.recordFailure(key)
      await safeAudit(db, logger, { accountId: account?.id ?? null, kind: 'sign_in_failed' })
      return html(
        c,
        401,
        renderSignInPage({ request, userCode, csrf, email, error: 'Invalid email or password.' })
      )
    }
    if (account.disabledAt) {
      for (const key of backoffKeys) backoff.recordFailure(key)
      return html(c, 403, renderErrorPage('This account is disabled.'))
    }

    let secret: string
    try {
      secret = openSecretText(deps.encryptionKey, account.totpSecret)
    } catch (caught) {
      if (!(caught instanceof SecretBoxError)) throw caught
      logger.error('stored TOTP secret could not be decrypted', { accountId: account.id })
      return html(c, 500, renderErrorPage('Sign-in is temporarily unavailable.'))
    }
    const totpStep = verifyTotpStep(secret, totp, now())
    if (totpStep === null) {
      for (const key of backoffKeys) backoff.recordFailure(key)
      await safeAudit(db, logger, { accountId: account.id, kind: 'totp_failed' })
      return html(
        c,
        401,
        renderSignInPage({ request, userCode, csrf, email, error: 'Invalid authentication code.' })
      )
    }

    for (const key of backoffKeys) backoff.recordSuccess(key)
    const code = randomToken()
    const accepted = await db.withTransaction(async (tx) => {
      // One transaction with the step advance: two sign-ins cannot both spend the same code step.
      if (!(await advanceTotpStep(tx, account.id, totpStep))) return false
      await insertAuthCode(tx, {
        codeHash: sha256(code),
        accountId: account.id,
        clientId: request.clientId,
        codeChallenge: request.codeChallenge,
        redirectUri: request.redirectUri,
        nonce: request.nonce,
        state: request.state,
        scope: request.scope,
        localProfileId: request.localProfileId,
        ttlSeconds: AUTH_CODE_TTL_MS / 1000
      })
      await markAccountLogin(tx, account.id)
      return true
    })
    if (!accepted) {
      for (const key of backoffKeys) backoff.recordFailure(key)
      await safeAudit(db, logger, { accountId: account.id, kind: 'totp_replayed' })
      return html(
        c,
        401,
        renderSignInPage({ request, userCode, csrf, email, error: 'Invalid authentication code.' })
      )
    }
    await safeAudit(db, logger, { accountId: account.id, kind: 'sign_in' })

    const target = new URL(request.redirectUri)
    target.searchParams.set('code', code)
    target.searchParams.set('state', request.state)
    noStore(c)
    // __Host- requires Secure, Path=/ and no Domain: a sibling host cannot overwrite the cookie.
    c.header(
      'Set-Cookie',
      `${AUTH_COOKIE}=${encodeURIComponent(authCookieValue(account.id, now() + 12 * 60 * 60_000))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200; Secure`
    )
    return c.redirect(target.toString(), 302)
  })

  // ---- session ---------------------------------------------------------------------------

  router.post('/v1/desktop/auth/session', jsonBody, async (c) => {
    const body = SessionBody.safeParse(await readJson(c))
    if (!body.success) return error(c, 400, 'invalid_request')

    // The desktop endpoint only redeems codes it minted; a console code must use the console callback.
    const redeemed = await redeemAuthorizationCode({ db, now }, body.data, 'orca-desktop')
    if (!redeemed.ok) return error(c, redeemed.status, redeemed.code)
    const account = redeemed.account

    const access = await issueAccessToken(account.id)
    const refreshToken = randomToken()
    await db.withTransaction((tx) =>
      createSessionFamily(tx, {
        accountId: account.id,
        refreshTokenHash: sha256(refreshToken),
        refreshTokenCiphertext: sealSecret(deps.encryptionKey, refreshToken),
        refreshExpiresInSeconds: REFRESH_TOKEN_TTL_SECONDS,
        accessJti: access.jti,
        accessExpiresAt: new Date(access.expiresAt),
        userAgent: c.req.header('user-agent') ?? null,
        ip: clientIp(c)
      })
    )
    await safeAudit(db, logger, { accountId: account.id, kind: 'session_created' })
    return json(
      c,
      200,
      await buildSession({ account, refreshToken, access: { token: access.token, expiresAt: access.expiresAt } })
    )
  })

  // ---- refresh ---------------------------------------------------------------------------

  router.post('/v1/desktop/auth/refresh', jsonBody, async (c) => {
    const body = RefreshBody.safeParse(await readJson(c))
    if (!body.success) return error(c, 400, 'invalid_request')
    const presented = body.data.refreshToken
    const requestUserAgent = c.req.header('user-agent') ?? null
    const requestIp = clientIp(c)

    type Audit = { accountId: string; kind: string; detail?: Record<string, unknown> }
    const result = await db.withTransaction(async (tx) => {
      const row = await loadRefreshTokenForUpdate(tx, sha256(presented))
      if (!row) return { status: 'invalid' as const }
      if (row.familyRevokedAt) return { status: 'invalid' as const }

      const account = await findAccountById(tx, row.accountId)
      if (!account || account.disabledAt) {
        await revokeFamily(tx, row.familyId, 'account_disabled')
        return { status: 'invalid' as const }
      }

      const revoke = async (reason: string, audit: Audit) => {
        await revokeFamily(tx, row.familyId, reason)
        return { status: 'invalid' as const, audit }
      }

      if (row.usedAt) {
        const withinGrace = now() - row.usedAt.getTime() <= REFRESH_REUSE_GRACE_MS
        const audit: Audit = {
          accountId: account.id,
          kind: 'refresh_grace_replayed',
          detail: { familyId: row.familyId, outcome: 'rejected' }
        }
        if (!withinGrace || !row.successorId || row.graceReplayedAt) {
          return revoke('refresh_reuse', audit)
        }
        const successor = await loadRefreshTokenById(tx, row.successorId)
        // Only the immediate predecessor may use grace, and only while its successor is unused.
        if (!successor || successor.usedAt || successor.expiresAt.getTime() <= now()) {
          return revoke('refresh_reuse', audit)
        }
        const session = await findSessionForFamily(tx, row.familyId)
        const userAgentMismatch =
          session?.userAgent !== undefined && session?.userAgent !== null && session.userAgent !== requestUserAgent
        const ipMismatch = session?.ip !== undefined && session?.ip !== null && session.ip !== requestIp
        if (userAgentMismatch || ipMismatch) {
          await revokeFamily(tx, row.familyId, 'refresh_grace_mismatch')
          return {
            status: 'invalid' as const,
            audit: {
              accountId: account.id,
              kind: 'refresh_grace_mismatch',
              detail: { familyId: row.familyId, userAgentMismatch, ipMismatch }
            }
          }
        }
        let refreshToken: string
        try {
          refreshToken = openSecretText(deps.encryptionKey, successor.tokenCiphertext)
        } catch (caught) {
          if (!(caught instanceof SecretBoxError)) throw caught
          return revoke('refresh_unreadable', audit)
        }
        await markGraceReplayed(tx, row.id)
        const access = await issueAccessToken(account.id)
        await touchSession(tx, {
          familyId: row.familyId,
          accessJti: access.jti,
          accessExpiresAt: new Date(access.expiresAt)
        })
        return {
          status: 'ok' as const,
          account,
          refreshToken,
          access,
          reused: true,
          audit: {
            accountId: account.id,
            kind: 'refresh_grace_replayed',
            detail: { familyId: row.familyId, outcome: 'accepted' }
          }
        }
      }

      if (row.expiresAt.getTime() <= now()) {
        await revokeFamily(tx, row.familyId, 'refresh_expired')
        return { status: 'invalid' as const }
      }

      const refreshToken = randomToken()
      await markRefreshUsed(tx, row.id)
      const successorId = await insertRefreshToken(tx, {
        familyId: row.familyId,
        tokenHash: sha256(refreshToken),
        tokenCiphertext: sealSecret(deps.encryptionKey, refreshToken),
        expiresInSeconds: REFRESH_TOKEN_TTL_SECONDS
      })
      await setRefreshSuccessor(tx, row.id, successorId)
      const access = await issueAccessToken(account.id)
      await touchSession(tx, {
        familyId: row.familyId,
        accessJti: access.jti,
        accessExpiresAt: new Date(access.expiresAt)
      })
      return { status: 'ok' as const, account, refreshToken, access, reused: false }
    })

    if (result.status === 'invalid') {
      if ('audit' in result && result.audit) await safeAudit(db, logger, result.audit)
      return error(c, 401, 'invalid_refresh_token')
    }
    if ('audit' in result && result.audit) await safeAudit(db, logger, result.audit)
    if (result.reused) {
      logger.info('refresh token replayed inside grace', { accountId: result.account.id })
    }
    return json(
      c,
      200,
      await buildSession({
        account: result.account,
        refreshToken: result.refreshToken,
        access: { token: result.access.token, expiresAt: result.access.expiresAt }
      })
    )
  })

  // ---- capabilities / profile / org ------------------------------------------------------

  router.post('/v1/desktop/auth/capabilities', jsonBody, async (c) => {
    const auth = await sessionAuth(c)
    if (!auth.ok) return auth.response
    const account = await findAccountById(db, auth.sub)
    if (!account || account.disabledAt) return error(c, 401, 'invalid_token')
    return json(c, 200, {
      cloud: cloudSummary(account, config),
      organizations: [],
      capabilities: sessionFlags(now())
    })
  })

  router.post('/v1/desktop/auth/profile', jsonBody, async (c) => {
    const auth = await sessionAuth(c)
    if (!auth.ok) return auth.response
    const body = ProfileBody.safeParse(await readJson(c))
    if (!body.success) return error(c, 400, 'invalid_request')
    if (body.data.orgId !== undefined && body.data.orgId !== config.auth.organizationId) {
      return error(c, 404, 'unknown_org')
    }
    const account = await findAccountById(db, auth.sub)
    if (!account || account.disabledAt) return error(c, 401, 'invalid_token')
    const live = await findLiveRefreshForAccount(db, sha256(body.data.refreshToken), account.id)
    if (!live) return error(c, 401, 'invalid_refresh_token')

    if (body.data.name !== undefined) {
      const name = body.data.name.trim().replace(CONTROL_GLOBAL, '')
      await updateDisplayName(db, account.id, name.length > 0 ? name.slice(0, 100) : null)
    }
    const updated = (await findAccountById(db, account.id)) ?? account
    const access = await issueAccessToken(updated.id)
    // The returned access token is now the current one for this session family.
    await touchSession(db, {
      familyId: auth.familyId,
      accessJti: access.jti,
      accessExpiresAt: new Date(access.expiresAt)
    })
    return json(
      c,
      200,
      await buildSession({
        account: updated,
        refreshToken: body.data.refreshToken,
        access: { token: access.token, expiresAt: access.expiresAt }
      })
    )
  })

  router.post('/v1/desktop/auth/org', jsonBody, async (c) => {
    const auth = await sessionAuth(c)
    if (!auth.ok) return auth.response
    const body = OrgBody.safeParse(await readJson(c))
    if (!body.success) return error(c, 400, 'invalid_request')
    if (body.data.orgId !== config.auth.organizationId) return error(c, 404, 'unknown_org')
    const account = await findAccountById(db, auth.sub)
    if (!account || account.disabledAt) return error(c, 401, 'invalid_token')
    return json(c, 200, {
      cloud: cloudSummary(account, config),
      organizations: [],
      capabilities: sessionFlags(now())
    })
  })

  router.post('/v1/desktop/auth/logout', jsonBody, async (c) => {
    let refreshToken: string | undefined
    try {
      const body = (await c.req.json()) as { refreshToken?: unknown }
      if (typeof body.refreshToken === 'string' && body.refreshToken.length > 0) {
        refreshToken = body.refreshToken
      }
    } catch {
      refreshToken = undefined
    }
    if (refreshToken) {
      await db.withTransaction(async (tx) => {
        const row = await loadRefreshTokenForUpdate(tx, sha256(refreshToken as string))
        if (row) await revokeFamily(tx, row.familyId, 'logout')
      })
      await safeAudit(db, logger, { accountId: null, kind: 'logout' })
    }
    noStore(c)
    return c.body(null, 204)
  })

  // ---- connector-token -------------------------------------------------------------------

  router.post('/v1/desktop/auth/connector-token', jsonBody, async (c) => {
    const auth = await sessionAuth(c)
    if (!auth.ok) return auth.response
    const body = ConnectorBody.safeParse(await readJson(c))
    if (!body.success) return error(c, 400, 'invalid_request')
    const machineId = body.data.machineId
    const hostKey = body.data.hostKey

    const account = await findAccountById(db, auth.sub)
    if (!account || account.disabledAt) return error(c, 401, 'invalid_token')

    const existing = await db.query(
      'SELECT revoked_at FROM machines WHERE account_id = $1 AND machine_id = $2',
      [account.id, machineId]
    )
    if (existing.rows[0] && existing.rows[0].revoked_at !== null) {
      return error(c, 403, 'machine_mismatch')
    }

    return mintConnectorToken(c, {
      account,
      machineId,
      proof: isHostProof(hostKey) ? hostKey : undefined,
      hasProofField: hostKey !== undefined,
      sessionCreatedAt: auth.createdAt
    })
  })

  async function mintConnectorToken(
    c: Context,
    input: {
      account: AccountRow
      machineId: string
      proof: HostProof | undefined
      hasProofField: boolean
      sessionCreatedAt: Date
    }
  ): Promise<Response> {
    const { account, machineId, proof } = input
    if (input.hasProofField && !proof) return error(c, 403, 'host_proof_invalid')
    if (!proof) return error(c, 403, 'host_proof_required')

    // Verify the signature before spending the nonce: a forged proof must not burn a valid one.
    const verification = verifyHostProof(proof, { userId: account.id, machineId }, now())
    if (!verification.ok) {
      return verification.reason === 'host_proof_stale'
        ? error(c, 403, 'host_proof_stale', { serverTime: verification.serverTime })
        : error(c, 403, verification.reason)
    }
    const nonceAccepted = await consumeHostProofNonce(db, {
      nonce: proof.nonce,
      accountId: account.id,
      machineId,
      ttlSeconds: HOST_PROOF_NONCE_TTL_SECONDS
    })
    if (!nonceAccepted) return error(c, 403, 'host_proof_replayed')

    // The requesting session, not the account's last login, authorises a first bind or a reset.
    const sessionFresh = now() - input.sessionCreatedAt.getTime() <= HOST_KEY_RESET_WINDOW_MS

    const outcome = await db.withTransaction(async (tx) => {
      // Serialises the account-wide key cap and first-bind decisions across concurrent mints.
      if (!(await lockAccount(tx, account.id))) return 'invalid_token' as const
      let machine = await lockMachine(tx, account.id, machineId)
      if (machine?.revokedAt) return 'machine_mismatch' as const
      if (!machine) {
        if ((await countLiveMachines(tx, account.id)) >= maxMachines) {
          return 'machine_limit' as const
        }
        machine = await insertMachine(tx, account.id, machineId, {})
        // Another transaction may have won the insert; re-read it under the same lock.
        if (!machine) machine = await lockMachine(tx, account.id, machineId)
        if (!machine) return 'machine_mismatch' as const
      }

      const boundKeys = await liveHostKeys(tx, account.id, machineId)
      if (proof.reset === true) {
        if (!sessionFresh) return 'recent_sign_in_required' as const
        await revokeHostKeysForMachine(tx, account.id, machineId)
        await insertHostKey(tx, { accountId: account.id, machineId, publicKey: proof.publicKey })
        await insertAuditEvent(tx, {
          accountId: account.id,
          machineId,
          kind: 'host_key_bound',
          detail: { reset: true }
        })
      } else if (boundKeys.length === 0) {
        if (!sessionFresh) return 'recent_sign_in_required' as const
        if ((await countLiveHostKeys(tx, account.id)) >= maxHostKeys) {
          return 'host_key_limit' as const
        }
        await insertHostKey(tx, { accountId: account.id, machineId, publicKey: proof.publicKey })
        await insertAuditEvent(tx, {
          accountId: account.id,
          machineId,
          kind: 'host_key_bound',
          detail: { reset: false }
        })
      } else {
        const match = boundKeys.find((key) => key.publicKey === proof.publicKey)
        if (!match) return 'host_key_mismatch' as const
        await touchHostKey(tx, match.id)
      }

      await touchMachine(tx, account.id, machineId)
      await insertAuditEvent(tx, {
        accountId: account.id,
        machineId,
        kind: 'connector_token_minted',
        detail: { reset: proof.reset === true }
      })
      return 'ok' as const
    })
    if (outcome !== 'ok') {
      return outcome === 'invalid_token'
        ? error(c, 401, 'invalid_token')
        : error(c, 403, outcome)
    }

    const token = await signJwt(keys, {
      audience: CONNECTOR_AUDIENCE,
      purpose: CONNECTOR_PURPOSE,
      subject: account.id,
      issuer,
      expiresInSeconds: 5 * 60,
      extraClaims: { mid: machineId },
      now: now()
    })
    return json(c, 200, { connectorToken: token.token, expiresAt: token.expiresAt })
  }

  // ---- JWKS ------------------------------------------------------------------------------

  router.get('/.well-known/jwks.json', (c) => {
    c.header('Cache-Control', 'public, max-age=60')
    return c.json(publicJwks(keys, now()))
  })

  router.onError((caught, c) => {
    if (caught instanceof InvalidRequest) return error(c, 400, 'invalid_request')
    if (caught instanceof BearerError) return error(c, caught.status, caught.code)
    if (caught instanceof z.ZodError) return error(c, 400, 'invalid_request')
    logger.error('identity request failed', {
      error: caught instanceof Error ? { name: caught.name, message: caught.message } : String(caught)
    })
    return error(c, 500, 'internal')
  })

  return router
}

class InvalidRequest extends Error {
  override name = 'InvalidRequest'
}

function formRecord(body: Record<string, unknown>): Record<string, string | undefined> {
  const record: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(body)) {
    if (typeof value === 'string') record[key] = value
    else if (Array.isArray(value) && typeof value[0] === 'string') record[key] = value[0]
  }
  return record
}

async function safeAudit(
  db: Database,
  logger: Logger,
  event: { accountId: string | null; machineId?: string | null; kind: string; detail?: Record<string, unknown> }
): Promise<void> {
  try {
    await insertAuditEvent(db, event)
  } catch (error) {
    logger.warn('audit write failed', { kind: event.kind, error: error instanceof Error ? error.name : 'unknown' })
  }
}

// Kept exported so the boot path and the CLI share one validation of the key material.
export function encryptionKeyFrom(config: Config): Buffer {
  if (!config.tokenEncryptionKey) throw new Error('TOKEN_ENCRYPTION_KEY is required for identity')
  return decodeEncryptionKey(config.tokenEncryptionKey)
}
