import { createHash, timingSafeEqual } from 'node:crypto'
import { isIP } from 'node:net'
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import type { Config } from '../config.js'
import type { Database } from '../db/pool.js'
import {
  SecretBoxError,
  openSecretText,
  sealSecret,
  decodeEncryptionKey
} from '../auth/secret-box.js'
import { hashPassword, verifyPassword } from '../auth/password.js'
import { FailureBackoff, Semaphore } from '../auth/rate-limit.js'
import { verifyTotp } from '../auth/totp.js'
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
import {
  consumeAuthCode,
  consumeHostProofNonce,
  countLiveHostKeys,
  countLiveMachines,
  createSessionFamily,
  findAccountByEmail,
  findAccountById,
  findLiveRefreshForAccount,
  insertAuditEvent,
  insertAuthCode,
  insertHostKey,
  insertMachine,
  insertRefreshToken,
  liveHostKeys,
  loadRefreshTokenById,
  loadRefreshTokenForUpdate,
  lockMachine,
  markAccountLogin,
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
const SIGN_IN_PAGE_TTL_MS = 10 * 60_000

const CONTROL = /[\u0000-\u001f\u007f]/
const CONTROL_GLOBAL = /[\u0000-\u001f\u007f]/g
const AUTH_COOKIE = 'kairo_auth'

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
  const origin = config.publicBaseUrl
  const issuer = config.publicBaseUrl
  const backoff =
    deps.backoff ??
    new FailureBackoff({ threshold: 5, baseDelayMs: 30_000, maxDelayMs: 15 * 60_000, now })
  const scryptSemaphore = new Semaphore(2)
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
  ): Promise<{ ok: true; sub: string } | { ok: false; response: Response }> => {
    try {
      const identity = await verifyBearer(db, keys, c.req.header('authorization'), 'session', issuer)
      return { ok: true, sub: identity.sub }
    } catch (caught) {
      if (caught instanceof BearerError) {
        return { ok: false, response: error(c, caught.status, caught.code) }
      }
      throw caught
    }
  }

  const clientIp = (c: Context): string | null => {
    const hops = config.auth.trustedProxyHops
    const forwarded = c.req.header('x-forwarded-for')
    if (hops > 0 && forwarded) {
      const parts = forwarded
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part.length > 0)
      const candidate = parts.length >= hops ? parts[parts.length - hops] : undefined
      if (candidate && isIP(candidate) !== 0) return candidate
    }
    const incoming = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)
      ?.incoming
    const address = incoming?.socket?.remoteAddress
    return address && isIP(address) !== 0 ? address : null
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

  router.post('/v1/desktop/auth/authorize', async (c) => {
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

    const ip = clientIp(c)
    const backoffKeys = [`email:${email.toLowerCase()}`, `ip:${ip ?? 'unknown'}`]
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
    dummyHash ??= scryptSemaphore.run(() => hashPassword('kairo-unknown-account-timing-equaliser'))
    const stored = account?.passwordHash ?? (await dummyHash)
    const verified = await scryptSemaphore.run(() => verifyPassword(password, stored))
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
    if (!verifyTotp(secret, totp, now())) {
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
    await db.withTransaction(async (tx) => {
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
    })
    await safeAudit(db, logger, { accountId: account.id, kind: 'sign_in' })

    const target = new URL(request.redirectUri)
    target.searchParams.set('code', code)
    target.searchParams.set('state', request.state)
    noStore(c)
    const secure = origin.startsWith('https:') ? '; Secure' : ''
    c.header(
      'Set-Cookie',
      `${AUTH_COOKIE}=${encodeURIComponent(authCookieValue(account.id, now() + 12 * 60 * 60_000))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200${secure}`
    )
    return c.redirect(target.toString(), 302)
  })

  // ---- session ---------------------------------------------------------------------------

  router.post('/v1/desktop/auth/session', async (c) => {
    const body = SessionBody.safeParse(await readJson(c))
    if (!body.success) return error(c, 400, 'invalid_request')

    const consumed = await consumeAuthCode(db, sha256(body.data.code))
    if (!consumed) return error(c, 400, 'invalid_grant')
    if (
      !safeEqual(pkceChallenge(body.data.codeVerifier), consumed.codeChallenge) ||
      consumed.redirectUri !== body.data.redirectUri ||
      consumed.state !== body.data.state ||
      consumed.nonce !== body.data.nonce ||
      consumed.localProfileId !== body.data.localProfileId
    ) {
      return error(c, 400, 'invalid_grant')
    }

    const account = await findAccountById(db, consumed.accountId)
    if (!account || account.disabledAt) return error(c, 403, 'account_disabled')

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

  router.post('/v1/desktop/auth/refresh', async (c) => {
    const body = RefreshBody.safeParse(await readJson(c))
    if (!body.success) return error(c, 400, 'invalid_request')
    const presented = body.data.refreshToken

    const result = await db.withTransaction(async (tx) => {
      const row = await loadRefreshTokenForUpdate(tx, sha256(presented))
      if (!row) return { status: 'invalid' as const }
      if (row.familyRevokedAt) return { status: 'invalid' as const }

      const account = await findAccountById(tx, row.accountId)
      if (!account || account.disabledAt) {
        await revokeFamily(tx, row.familyId, 'account_disabled')
        return { status: 'invalid' as const }
      }

      if (row.usedAt) {
        const withinGrace = now() - row.usedAt.getTime() <= REFRESH_REUSE_GRACE_MS
        if (!withinGrace || !row.successorId) {
          await revokeFamily(tx, row.familyId, 'refresh_reuse')
          return { status: 'invalid' as const }
        }
        const successor = await loadRefreshTokenById(tx, row.successorId)
        if (!successor || successor.expiresAt.getTime() <= now()) {
          await revokeFamily(tx, row.familyId, 'refresh_reuse')
          return { status: 'invalid' as const }
        }
        let refreshToken: string
        try {
          refreshToken = openSecretText(deps.encryptionKey, successor.tokenCiphertext)
        } catch (caught) {
          if (!(caught instanceof SecretBoxError)) throw caught
          await revokeFamily(tx, row.familyId, 'refresh_unreadable')
          return { status: 'invalid' as const }
        }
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
          reused: true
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

    if (result.status === 'invalid') return error(c, 401, 'invalid_refresh_token')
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

  router.post('/v1/desktop/auth/capabilities', async (c) => {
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

  router.post('/v1/desktop/auth/profile', async (c) => {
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

  router.post('/v1/desktop/auth/org', async (c) => {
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

  router.post('/v1/desktop/auth/logout', async (c) => {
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

  router.post('/v1/desktop/auth/connector-token', async (c) => {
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
      hasProofField: hostKey !== undefined
    })
  })

  async function mintConnectorToken(
    c: Context,
    input: {
      account: AccountRow
      machineId: string
      proof: HostProof | undefined
      hasProofField: boolean
    }
  ): Promise<Response> {
    const { account, machineId, proof } = input
    if (input.hasProofField && !proof) return error(c, 403, 'host_proof_invalid')
    if (!proof) return error(c, 403, 'host_proof_required')

    const nonceAccepted = await consumeHostProofNonce(db, {
      nonce: proof.nonce,
      accountId: account.id,
      machineId,
      ttlSeconds: HOST_PROOF_NONCE_TTL_SECONDS
    })
    if (!nonceAccepted) return error(c, 403, 'host_proof_replayed')

    const verification = verifyHostProof(proof, { userId: account.id, machineId }, now())
    if (!verification.ok) {
      return verification.reason === 'host_proof_stale'
        ? error(c, 403, 'host_proof_stale', { serverTime: verification.serverTime })
        : error(c, 403, verification.reason)
    }

    const outcome = await db.withTransaction(async (tx) => {
      let machine = await lockMachine(tx, account.id, machineId)
      if (machine?.revokedAt) return 'machine_mismatch' as const
      if (!machine) {
        if ((await countLiveMachines(tx, account.id)) >= maxMachines) {
          return 'machine_limit' as const
        }
        machine = await insertMachine(tx, account.id, machineId, {})
      }

      const boundKeys = await liveHostKeys(tx, account.id, machineId)
      if (proof.reset === true) {
        const freshSignIn =
          account.lastLoginAt !== null &&
          now() - account.lastLoginAt.getTime() <= HOST_KEY_RESET_WINDOW_MS
        if (!freshSignIn) return 'recent_sign_in_required' as const
        await revokeHostKeysForMachine(tx, account.id, machineId)
        await insertHostKey(tx, { accountId: account.id, machineId, publicKey: proof.publicKey })
      } else if (boundKeys.length === 0) {
        if (account.id && (await countLiveHostKeys(tx, account.id)) >= maxHostKeys) {
          return 'host_key_limit' as const
        }
        await insertHostKey(tx, { accountId: account.id, machineId, publicKey: proof.publicKey })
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
    if (outcome !== 'ok') return error(c, 403, outcome)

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
