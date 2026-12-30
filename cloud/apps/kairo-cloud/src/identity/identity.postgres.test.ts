import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { SigningKey, SigningKeys } from '../auth/signing-keys.js'
import {
  ACCESS_AUDIENCE,
  CONNECTOR_AUDIENCE,
  CONNECTOR_PURPOSE,
  SESSION_PURPOSE,
  loadSigningKeys,
  signJwt,
  verifyJwt
} from '../auth/signing-keys.js'
import { hashPassword } from '../auth/password.js'
import { FailureBackoff } from '../auth/rate-limit.js'
import { decodeEncryptionKey, sealSecret } from '../auth/secret-box.js'
import { totpAt } from '../auth/totp.js'
import { parseConfig, type Config } from '../config.js'
import { latestVersion, loadMigrations, migrate } from '../db/migrate.js'
import { createDatabase, type Database } from '../db/pool.js'
import { createTeamFor } from '../teams/team-store.js'
import { createLogger, type Logger } from '../logger.js'
import { runAuditRetention, runRetention } from '../maintenance/retention.js'
import { createApp } from '../server.js'
import { hostProofMessage } from './host-proof.js'
import { createIdentityRoutes } from './identity-service.js'
import { revokeFamiliesForAccount, updatePasswordHash } from './identity-store.js'

const databaseUrl = process.env.TEST_DATABASE_URL
const EMAIL = 'owner@example.test'
const PASSWORD = 'correct horse battery staple'
const TOTP_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP'
const REDIRECT = 'http://127.0.0.1:49152/auth/callback'

function p256Material(): string {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  return privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
}

function base64urlSha256(value: string): string {
  return createHash('sha256').update(value).digest('base64url')
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value).digest()
}

function hostKeyPair(): {
  privateKey: ReturnType<typeof generateKeyPairSync>['privateKey']
  x: string
} {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const jwk = publicKey.export({ format: 'jwk' }) as { x: string }
  return { privateKey, x: jwk.x }
}

// oxlint-disable-next-line typescript/no-explicit-any -- SAFETY: test JSON payloads are asserted through these dynamic records.
type Json = Record<string, any>

describe.skipIf(!databaseUrl)('identity against PostgreSQL', () => {
  const schema = `kairo_identity_test_${randomBytes(6).toString('hex')}`
  let admin: Database
  let db: Database
  let config: Config
  let keys: SigningKeys
  let encryptionKey: Buffer
  let passwordHash: string
  let accountId: string
  let app: ReturnType<typeof createApp>
  let logs: string[]
  let clock: number
  let backoff: FailureBackoff

  beforeAll(async () => {
    const url = new URL(databaseUrl as string)
    admin = createDatabase(
      url.href,
      createLogger('error', () => {})
    )
    await admin.query(`CREATE SCHEMA ${schema}`)
    url.searchParams.set('options', `-c search_path=${schema},public`)
    db = createDatabase(
      url.href,
      createLogger('error', () => {})
    )

    const signingMaterial = p256Material()
    const encryptionKeyBase64 = randomBytes(32).toString('base64')
    config = parseConfig({
      PUBLIC_BASE_URL: 'http://127.0.0.1:8080',
      DATABASE_URL: databaseUrl as string,
      SESSION_SIGNING_KEY: signingMaterial,
      SESSION_SIGNING_KEY_ID: 'test-1',
      TOKEN_ENCRYPTION_KEY: encryptionKeyBase64,
      AUTH_ORG_ID: 'org-1',
      AUTH_ORG_NAME: 'Org One'
    })
    keys = loadSigningKeys({ kid: 'test-1', material: signingMaterial }, undefined)
    encryptionKey = decodeEncryptionKey(encryptionKeyBase64)
    passwordHash = await hashPassword(PASSWORD)
    await migrate(db, loadMigrations())
  }, 60_000)

  afterAll(async () => {
    await db?.close()
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await admin?.close()
  })

  beforeEach(async () => {
    await db.query(
      'TRUNCATE audit_events, host_key_nonces, host_keys, refresh_tokens, session_families, sessions, auth_codes, machines, accounts, teams RESTART IDENTITY CASCADE'
    )
    const inserted = await db.query(
      `INSERT INTO accounts (email, display_name, password_hash, totp_secret)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [EMAIL, 'Owner', passwordHash, sealSecret(encryptionKey, TOTP_SECRET)]
    )
    accountId = String(inserted.rows[0]?.id)
    await createTeamFor(db, { accountId, name: null, fallbackName: 'Team' })
    clock = Date.now()
    logs = []
    const logger: Logger = createLogger('debug', (line) => logs.push(line))
    backoff = new FailureBackoff({
      threshold: 3,
      baseDelayMs: 1_000,
      maxDelayMs: 60_000,
      now: () => clock
    })
    app = createApp({
      version: 'test',
      db,
      expectedMigration: latestVersion(loadMigrations()),
      logger,
      identity: createIdentityRoutes({
        db,
        logger,
        config,
        keys,
        encryptionKey,
        now: () => clock,
        backoff
      })
    })
  })

  function authorizeParams(overrides: Record<string, string> = {}): URLSearchParams {
    return new URLSearchParams({
      client_id: 'orca-desktop',
      response_type: 'code',
      redirect_uri: REDIRECT,
      scope: 'openid profile email offline_access',
      nonce: 'nonce-value',
      state: 'state-value',
      code_challenge: 'A'.repeat(43),
      code_challenge_method: 'S256',
      local_profile_id: 'profile-1',
      ...overrides
    })
  }

  async function fetchPage(params: URLSearchParams, headers: Record<string, string> = {}) {
    const response = await app.request(`/v1/desktop/auth/authorize?${params.toString()}`, {
      headers
    })
    const page = await response.text()
    const csrf = /name="csrf" value="([^"]*)"/.exec(page)?.[1]
    return { response, page, csrf }
  }

  async function postApproval(
    params: URLSearchParams,
    csrf: string,
    options: { decision?: string; email?: string; password?: string; totp?: string } = {},
    headers: Record<string, string> = {}
  ) {
    const form = new URLSearchParams({
      ...Object.fromEntries(params),
      csrf,
      decision: options.decision ?? 'approve',
      email: options.email ?? EMAIL,
      password: options.password ?? PASSWORD,
      totp: options.totp ?? (totpAt(TOTP_SECRET, clock) as string)
    })
    return app.request('/v1/desktop/auth/authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
      body: form.toString()
    })
  }

  async function obtainCode(
    overrides: Record<string, string> = {},
    headers: Record<string, string> = {}
  ) {
    const verifier = randomBytes(32).toString('base64url')
    const params = authorizeParams({ code_challenge: base64urlSha256(verifier), ...overrides })
    const { response, page, csrf } = await fetchPage(params, headers)
    expect(response.status).toBe(200)
    expect(csrf).toBeTruthy()
    const approval = await postApproval(params, csrf as string, {}, headers)
    const location = approval.headers.get('location')
    return {
      verifier,
      params,
      page,
      approval,
      code: location ? new URL(location).searchParams.get('code') : null
    }
  }

  function post(path: string, body: unknown, headers: Record<string, string> = {}) {
    return app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body)
    })
  }

  function exchange(
    obtained: { verifier: string; params: URLSearchParams; code: string | null },
    overrides: Record<string, string> = {},
    headers: Record<string, string> = {}
  ) {
    return post(
      '/v1/desktop/auth/session',
      {
        code: obtained.code,
        codeVerifier: obtained.verifier,
        nonce: obtained.params.get('nonce'),
        redirectUri: obtained.params.get('redirect_uri'),
        state: obtained.params.get('state'),
        localProfileId: obtained.params.get('local_profile_id'),
        ...overrides
      },
      headers
    )
  }

  async function signIn(headers: Record<string, string> = {}) {
    const obtained = await obtainCode({}, headers)
    const response = await exchange(obtained, {}, headers)
    expect(response.status).toBe(200)
    const json = (await response.json()) as Json
    return { ...obtained, response, session: json }
  }

  function bearer(token: string): Record<string, string> {
    return { authorization: `Bearer ${token}` }
  }

  function refresh(refreshToken: string, headers: Record<string, string> = {}) {
    return post('/v1/desktop/auth/refresh', { refreshToken }, headers)
  }

  function proof(
    key: { privateKey: ReturnType<typeof generateKeyPairSync>['privateKey']; x: string },
    machineId: string,
    options: { mode?: 'mint' | 'reset'; signedAt?: number; nonce?: string } = {}
  ) {
    const mode = options.mode ?? 'mint'
    const signedAt = options.signedAt ?? clock
    const nonce = options.nonce ?? randomBytes(12).toString('base64url')
    const signature = sign(
      null,
      Buffer.from(
        hostProofMessage({ userId: accountId, machineId, publicKey: key.x, signedAt, nonce, mode })
      ),
      key.privateKey
    ).toString('base64url')
    return {
      publicKey: key.x,
      signedAt,
      nonce,
      signature,
      ...(mode === 'reset' ? { reset: true as const } : {})
    }
  }

  function mint(session: Json, machineId: string, hostKey?: unknown) {
    return post(
      '/v1/desktop/auth/connector-token',
      hostKey === undefined ? { machineId } : { machineId, hostKey },
      bearer(session.accessToken)
    )
  }

  it('completes the PKCE flow and returns exactly the client session shape', async () => {
    const signedIn = await signIn()
    const { session, page, response } = signedIn

    expect(page).not.toContain('<script')
    expect(signedIn.approval.status).toBe(302)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(Object.keys(session).sort()).toEqual([
      'accessToken',
      'capabilities',
      'cloud',
      'expiresAt',
      'organizations',
      'refreshToken'
    ])
    expect(session.organizations).toEqual([])
    expect(session.capabilities).toEqual({
      flags: { 'connector.hostKey': true },
      refreshedAt: expect.any(Number)
    })
    expect(session.expiresAt).toBeGreaterThan(1_600_000_000_000)
    expect(session.cloud.userId).toBe(accountId)
    expect(session.cloud.cloudProfileId).toBe(accountId)
    expect(session.cloud.email).toBe(EMAIL)
    expect(session.cloud.displayName).toBe('Owner')
    expect(session.cloud.activeOrgId).toBe('org-1')
    expect(typeof session.cloud.linkedAt).toBe('number')

    const verified = await verifyJwt(keys, session.accessToken, {
      audience: ACCESS_AUDIENCE,
      purpose: SESSION_PURPOSE,
      issuer: config.publicBaseUrl
    })
    expect(verified.sub).toBe(accountId)
  })

  it('serves a sign-in page with a strict CSP and no inline script', async () => {
    const { response, page } = await fetchPage(authorizeParams())
    expect(response.status).toBe(200)
    const csp = response.headers.get('content-security-policy') ?? ''
    expect(csp).toContain("default-src 'none'")
    expect(csp).not.toContain("script-src 'self'")
    expect(page).not.toMatch(/<script/i)
    expect(page).toContain('<form method="post" action="/v1/desktop/auth/authorize"')
    expect(page).toMatch(/class="code">[A-Z2-9]{4}<i>-<\/i>[A-Z2-9]{4}</)
  })

  it('rejects a wrong PKCE verifier', async () => {
    const obtained = await obtainCode()
    const response = await exchange(obtained, {
      codeVerifier: randomBytes(32).toString('base64url')
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'invalid_grant' })
  })

  it('rejects a replayed authorization code', async () => {
    const obtained = await obtainCode()
    expect((await exchange(obtained)).status).toBe(200)
    const replay = await exchange(obtained)
    expect(replay.status).toBe(400)
    expect(await replay.json()).toEqual({ error: 'invalid_grant' })
  })

  it('rejects an expired authorization code', async () => {
    const obtained = await obtainCode()
    await db.query("UPDATE auth_codes SET expires_at = now() - interval '1 second'")
    const response = await exchange(obtained)
    expect(response.status).toBe(400)
  })

  it('rejects a mismatched redirect, state, nonce and local profile id', async () => {
    const mismatches: Record<string, string>[] = [
      { redirectUri: 'http://127.0.0.1:49153/auth/callback' },
      { state: 'other-state' },
      { nonce: 'other-nonce' },
      { localProfileId: 'other-profile' }
    ]
    for (const mismatch of mismatches) {
      clock += 30_000
      const obtained = await obtainCode()
      const response = await exchange(obtained, mismatch)
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ error: 'invalid_grant' })
    }
  })

  it('denies consent with access_denied instead of issuing a code', async () => {
    const params = authorizeParams()
    const { csrf } = await fetchPage(params)
    const response = await postApproval(params, csrf as string, { decision: 'deny' })
    expect(response.status).toBe(302)
    const location = new URL(response.headers.get('location') as string)
    expect(location.origin).toBe('http://127.0.0.1:49152')
    expect(location.pathname).toBe('/auth/callback')
    expect(location.searchParams.get('error')).toBe('access_denied')
    expect(location.searchParams.get('state')).toBe('state-value')
    expect(location.searchParams.get('code')).toBeNull()
  })

  it('rejects a foreign redirect URI without redirecting to it', async () => {
    for (const redirect of [
      'https://evil.test/auth/callback',
      'http://127.0.0.1:1/other',
      'http://localhost:49152/auth/callback'
    ]) {
      const response = await app.request(
        `/v1/desktop/auth/authorize?${authorizeParams({ redirect_uri: redirect }).toString()}`
      )
      expect(response.status).toBe(400)
      expect(response.headers.get('location')).toBeNull()
      expect(await response.text()).toContain('Sign-in could not continue')
    }
  })

  it('still requires approval when a browser cookie is present', async () => {
    const signedIn = await signIn()
    const setCookie = signedIn.approval.headers.get('set-cookie') ?? ''
    const cookie = setCookie.split(';')[0] ?? ''
    expect(cookie.startsWith('__Host-kairo_auth=')).toBe(true)
    expect(setCookie).toMatch(/; Secure/)
    expect(setCookie).toMatch(/; Path=\//)
    expect(setCookie.toLowerCase()).not.toContain('domain=')
    const { response, page } = await fetchPage(authorizeParams(), { cookie })
    expect(response.status).toBe(200)
    expect(response.headers.get('location')).toBeNull()
    expect(page).toContain('Connect this computer?')
    expect(page).toContain('name="password"')
  })

  it('backs off repeated failures and resets the backoff after a success', async () => {
    const params = authorizeParams()
    const { csrf } = await fetchPage(params)
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await postApproval(params, csrf as string, { password: 'wrong-password' })
      expect(response.status).toBe(401)
      expect(await response.text()).toContain('Invalid email or password.')
    }
    const blocked = await postApproval(params, csrf as string, { password: 'wrong-password' })
    expect(blocked.status).toBe(429)
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(await blocked.text()).toContain('Too many attempts')

    clock += 5_000
    const success = await postApproval(params, csrf as string)
    expect(success.status).toBe(302)
    expect(success.headers.get('location')).toContain('code=')
  })

  it('uses the same error for an unknown email and a wrong password', async () => {
    const params = authorizeParams()
    const { csrf } = await fetchPage(params)
    const unknown = await postApproval(params, csrf as string, { email: 'nobody@example.test' })
    const wrong = await postApproval(params, csrf as string, { password: 'wrong-password' })
    expect(unknown.status).toBe(wrong.status)
    expect(await unknown.text()).toContain('Invalid email or password.')
    expect(await wrong.text()).toContain('Invalid email or password.')
  })

  it('requires a valid TOTP and an explicit code field', async () => {
    const params = authorizeParams()
    const { csrf } = await fetchPage(params)
    const missing = await postApproval(params, csrf as string, { totp: '' })
    expect(missing.status).toBe(400)
    const wrong = await postApproval(params, csrf as string, { totp: '000000' })
    expect(wrong.status).toBe(401)
    expect(await wrong.text()).toContain('Invalid authentication code.')
  })

  it('rotates refresh tokens and returns the same successor inside the grace window', async () => {
    const signedIn = await signIn()
    const first = signedIn.session.refreshToken as string
    const rotated = await refresh(first)
    expect(rotated.status).toBe(200)
    const second = ((await rotated.json()) as Json).refreshToken as string
    expect(second).not.toBe(first)

    const replay = await refresh(first)
    expect(replay.status).toBe(200)
    const replayed = ((await replay.json()) as Json).refreshToken as string
    expect(replayed).toBe(second)

    const next = await refresh(second)
    expect(next.status).toBe(200)
    const third = ((await next.json()) as Json).refreshToken as string
    expect(third).not.toBe(second)
  })

  it('revokes the whole family on reuse outside the grace window', async () => {
    const signedIn = await signIn()
    const first = signedIn.session.refreshToken as string
    const rotated = await refresh(first)
    const second = ((await rotated.json()) as Json).refreshToken as string

    await db.query(
      `UPDATE refresh_tokens SET used_at = now() - interval '2 minutes' WHERE token_hash = $1`,
      [createHash('sha256').update(first).digest()]
    )
    const reuse = await refresh(first)
    expect(reuse.status).toBe(401)
    expect(await reuse.json()).toEqual({ error: 'invalid_refresh_token' })

    const afterRevocation = await refresh(second)
    expect(afterRevocation.status).toBe(401)
    const family = await db.query(
      'SELECT revoked_at, revoked_reason FROM session_families ORDER BY created_at DESC LIMIT 1'
    )
    expect(family.rows[0]?.revoked_at).not.toBeNull()
    expect(family.rows[0]?.revoked_reason).toBe('refresh_reuse')
  })

  it('rejects a disabled account mid-session', async () => {
    const signedIn = await signIn()
    await db.query('UPDATE accounts SET disabled_at = now() WHERE id = $1', [accountId])

    const capabilities = await post(
      '/v1/desktop/auth/capabilities',
      {},
      bearer(signedIn.session.accessToken)
    )
    expect(capabilities.status).toBe(401)
    expect(await capabilities.json()).toEqual({ error: 'invalid_token' })

    const refreshed = await refresh(signedIn.session.refreshToken)
    expect(refreshed.status).toBe(401)
    expect(await refreshed.json()).toEqual({ error: 'invalid_refresh_token' })

    const key = hostKeyPair()
    const minted = await mint(signedIn.session, 'machine-disabled', proof(key, 'machine-disabled'))
    expect(minted.status).toBe(401)
  })

  it('rejects forged, expired and wrong-audience JWTs', async () => {
    const signedIn = await signIn()
    const foreign = loadSigningKeys({ kid: 'foreign', material: p256Material() }, undefined)
    const forge = (options: {
      audience?: string
      purpose?: string
      issuer?: string
      now?: number
    }) =>
      signJwt(foreign, {
        audience: options.audience ?? ACCESS_AUDIENCE,
        purpose: options.purpose ?? SESSION_PURPOSE,
        subject: accountId,
        issuer: options.issuer ?? config.publicBaseUrl,
        expiresInSeconds: 900,
        now: options.now ?? clock
      })
    const expiredByOwner = await signJwt(keys, {
      audience: ACCESS_AUDIENCE,
      purpose: SESSION_PURPOSE,
      subject: accountId,
      issuer: config.publicBaseUrl,
      expiresInSeconds: 900,
      now: clock - 3_600_000
    })
    const wrongAudience = await signJwt(keys, {
      audience: CONNECTOR_AUDIENCE,
      purpose: SESSION_PURPOSE,
      subject: accountId,
      issuer: config.publicBaseUrl,
      expiresInSeconds: 900,
      now: clock
    })
    const foreignToken = await forge({})

    // Flip the first signature character. The last base64url character carries only 4 significant
    // bits, so changing it can decode to the same signature bytes; the first one cannot.
    const [header, payload, signature] = signedIn.session.accessToken.split('.')
    const tamperedToken = `${header}.${payload}.${signature![0] === 'A' ? 'B' : 'A'}${signature!.slice(1)}`

    const tokens = [
      foreignToken.token,
      (await forge({ now: clock - 3_600_000 })).token,
      expiredByOwner.token,
      wrongAudience.token,
      tamperedToken
    ]
    for (const token of tokens) {
      const response = await post('/v1/desktop/auth/capabilities', {}, bearer(token))
      expect(response.status).toBe(401)
      expect(await response.json()).toEqual({ error: 'invalid_token' })
    }
  })

  it('mints a connector token whose sub equals cloud.userId', async () => {
    const signedIn = await signIn()
    const key = hostKeyPair()
    const response = await mint(signedIn.session, 'machine-1', proof(key, 'machine-1'))
    expect(response.status).toBe(200)
    const body = (await response.json()) as Json
    expect(body.wakeToken).toBeUndefined()
    expect(body.expiresAt).toBeGreaterThan(1_600_000_000_000)

    const verified = await verifyJwt(keys, body.connectorToken, {
      audience: CONNECTOR_AUDIENCE,
      purpose: CONNECTOR_PURPOSE,
      issuer: config.publicBaseUrl
    })
    expect(verified.sub).toBe(signedIn.session.cloud.userId)
    expect(verified.mid).toBe('machine-1')

    const machine = await db.query(
      'SELECT last_seen_at FROM machines WHERE account_id = $1 AND machine_id = $2',
      [accountId, 'machine-1']
    )
    expect(machine.rows[0]?.last_seen_at).not.toBeNull()
    const bound = await db.query("SELECT detail FROM audit_events WHERE kind = 'host_key_bound'")
    expect(bound.rows).toHaveLength(1)
    const detail = bound.rows[0]?.detail as Json | undefined
    expect(detail?.reset).toBe(false)
  })

  it('answers a stale host proof with serverTime', async () => {
    const signedIn = await signIn()
    const key = hostKeyPair()
    const response = await mint(
      signedIn.session,
      'machine-1',
      proof(key, 'machine-1', { signedAt: clock - 200_000 })
    )
    expect(response.status).toBe(403)
    const body = (await response.json()) as Json
    expect(body.error).toBe('host_proof_stale')
    expect(body.serverTime).toBe(clock)
  })

  it('rejects a replayed host-proof nonce', async () => {
    const signedIn = await signIn()
    const key = hostKeyPair()
    const nonce = randomBytes(12).toString('base64url')
    const hostKey = proof(key, 'machine-1', { nonce })
    expect((await mint(signedIn.session, 'machine-1', hostKey)).status).toBe(200)
    const replay = await mint(signedIn.session, 'machine-1', hostKey)
    expect(replay.status).toBe(403)
    expect(((await replay.json()) as Json).error).toBe('host_proof_replayed')
  })

  it('refuses a different host key and a mint without a proof', async () => {
    const signedIn = await signIn()
    const first = hostKeyPair()
    const second = hostKeyPair()
    expect((await mint(signedIn.session, 'machine-1', proof(first, 'machine-1'))).status).toBe(200)
    const other = await mint(signedIn.session, 'machine-1', proof(second, 'machine-1'))
    expect(other.status).toBe(403)
    expect(((await other.json()) as Json).error).toBe('host_key_mismatch')

    const withoutProof = await mint(signedIn.session, 'machine-2')
    expect(withoutProof.status).toBe(403)
    expect(((await withoutProof.json()) as Json).error).toBe('host_proof_required')
  })

  it('authorises a host-key reset only from the requesting session, not the account last login', async () => {
    const signedIn = await signIn()
    const first = hostKeyPair()
    const replacement = hostKeyPair()
    expect((await mint(signedIn.session, 'machine-1', proof(first, 'machine-1'))).status).toBe(200)

    // An unrelated sign-in refreshes accounts.last_login_at but must not make this old session fresh.
    await db.query(
      "UPDATE sessions SET created_at = now() - interval '11 minutes' WHERE account_id = $1",
      [accountId]
    )
    clock += 30_000
    await signIn()
    const stale = await mint(
      signedIn.session,
      'machine-1',
      proof(replacement, 'machine-1', { mode: 'reset' })
    )
    expect(stale.status).toBe(403)
    expect(((await stale.json()) as Json).error).toBe('recent_sign_in_required')

    clock += 30_000
    const fresh = await signIn()
    const reset = await mint(
      fresh.session,
      'machine-1',
      proof(replacement, 'machine-1', { mode: 'reset' })
    )
    expect(reset.status).toBe(200)
    expect((await mint(fresh.session, 'machine-1', proof(replacement, 'machine-1'))).status).toBe(
      200
    )
  })

  it('refuses a machine revoked mid-session', async () => {
    const signedIn = await signIn()
    const key = hostKeyPair()
    expect((await mint(signedIn.session, 'machine-1', proof(key, 'machine-1'))).status).toBe(200)
    await db.query("UPDATE machines SET revoked_at = now() WHERE machine_id = 'machine-1'")
    const revoked = await mint(signedIn.session, 'machine-1', proof(key, 'machine-1'))
    expect(revoked.status).toBe(403)
    expect(((await revoked.json()) as Json).error).toBe('machine_mismatch')
  })

  it('serves capabilities, profile, org and idempotent logout semantics', async () => {
    const signedIn = await signIn()
    const session = signedIn.session

    const capabilities = await post(
      '/v1/desktop/auth/capabilities',
      {},
      bearer(session.accessToken)
    )
    expect(capabilities.status).toBe(200)
    const capabilityBody = (await capabilities.json()) as Json
    expect(capabilityBody.cloud.userId).toBe(accountId)
    expect(capabilityBody.organizations).toEqual([])
    expect(capabilityBody.capabilities.flags).toEqual({ 'connector.hostKey': true })

    const profile = await post(
      '/v1/desktop/auth/profile',
      { name: 'Renamed Owner', refreshToken: session.refreshToken },
      bearer(session.accessToken)
    )
    expect(profile.status).toBe(200)
    const updated = (await profile.json()) as Json
    expect(updated.cloud.displayName).toBe('Renamed Owner')
    // Profile rotates the access token; the previous jti is no longer current for this family.
    expect(
      (await post('/v1/desktop/auth/capabilities', {}, bearer(session.accessToken))).status
    ).toBe(401)

    const unknownOrg = await post(
      '/v1/desktop/auth/org',
      { orgId: 'org-unknown' },
      bearer(updated.accessToken)
    )
    expect(unknownOrg.status).toBe(404)
    expect(await unknownOrg.json()).toEqual({ error: 'unknown_org' })

    const org = await post('/v1/desktop/auth/org', { orgId: 'org-1' }, bearer(updated.accessToken))
    expect(org.status).toBe(200)
    expect(((await org.json()) as Json).cloud.activeOrgId).toBe('org-1')

    const logout = await post('/v1/desktop/auth/logout', { refreshToken: session.refreshToken })
    expect(logout.status).toBe(204)
    expect(logout.headers.get('cache-control')).toBe('no-store')
    const again = await post('/v1/desktop/auth/logout', { refreshToken: session.refreshToken })
    expect(again.status).toBe(204)
    expect((await refresh(session.refreshToken)).status).toBe(401)
  })

  it('serves both keys during rotation and stops serving a retired one', async () => {
    let rotationClock = Date.now()
    const rotation = loadSigningKeys(
      { kid: 'new', material: p256Material() },
      { kid: 'old', material: p256Material(), notAfter: rotationClock + 60_000 },
      rotationClock
    )
    const logger = createLogger('error', () => {})
    const rotationApp = createApp({
      version: 'test',
      db,
      expectedMigration: latestVersion(loadMigrations()),
      logger,
      identity: createIdentityRoutes({
        db,
        logger,
        config,
        keys: rotation,
        encryptionKey,
        now: () => rotationClock
      })
    })

    const before = (await (await rotationApp.request('/.well-known/jwks.json')).json()) as Json
    expect(before.keys.map((key: Json) => key.kid).sort()).toEqual(['new', 'old'])
    expect(before.keys.every((key: Json) => key.alg === 'ES256' && key.use === 'sig')).toBe(true)

    const oldKey = rotation.all.find((key: SigningKey) => key.kid === 'old') as SigningKey
    const signedByOld = await signJwt(
      { current: oldKey, all: rotation.all },
      {
        audience: ACCESS_AUDIENCE,
        purpose: SESSION_PURPOSE,
        subject: accountId,
        issuer: config.publicBaseUrl,
        expiresInSeconds: 900,
        now: rotationClock
      }
    )
    // A live session row must name the token's jti (M2), even in this key-rotation probe.
    const family = await db.query(
      'INSERT INTO session_families (account_id) VALUES ($1) RETURNING id',
      [accountId]
    )
    await db.query(
      'INSERT INTO sessions (account_id, family_id, access_jti, expires_at) VALUES ($1, $2, $3, $4)',
      [accountId, String(family.rows[0]?.id), signedByOld.jti, new Date(rotationClock + 900_000)]
    )
    const accepted = await rotationApp.request('/v1/desktop/auth/capabilities', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...bearer(signedByOld.token) },
      body: '{}'
    })
    expect(accepted.status).toBe(200)

    rotationClock += 120_000
    const after = (await (await rotationApp.request('/.well-known/jwks.json')).json()) as Json
    expect(after.keys.map((key: Json) => key.kid)).toEqual(['new'])

    // The same unexpired token signed by the now-retired key is refused, not just hidden from JWKS.
    const retired = await rotationApp.request('/v1/desktop/auth/capabilities', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...bearer(signedByOld.token) },
      body: '{}'
    })
    expect(retired.status).toBe(401)
    expect(await retired.json()).toEqual({ error: 'invalid_token' })
  })

  it('redeems one authorization code exactly once under concurrency', async () => {
    const obtained = await obtainCode()
    const responses = await Promise.all([exchange(obtained), exchange(obtained)])
    const statuses = responses.map((response) => response.status).sort()
    expect(statuses).toEqual([200, 400])
  })

  it('answers concurrent refreshes with one rotation and one unspent grace successor', async () => {
    const signedIn = await signIn()
    const first = signedIn.session.refreshToken as string
    const responses = await Promise.all([refresh(first), refresh(first)])
    expect(responses.map((response) => response.status)).toEqual([200, 200])
    const bodies = (await Promise.all(responses.map((response) => response.json()))) as Json[]
    expect(bodies[0]?.refreshToken).toBe(bodies[1]?.refreshToken)
    const successor = bodies[0]?.refreshToken as string

    const stored = await db.query('SELECT used_at FROM refresh_tokens WHERE token_hash = $1', [
      sha256(successor)
    ])
    expect(stored.rows[0]?.used_at).toBeNull()
    const family = await db.query(
      'SELECT revoked_at FROM session_families ORDER BY created_at DESC LIMIT 1'
    )
    expect(family.rows[0]?.revoked_at).toBeNull()
  })

  it('revokes the family when the oldest token in a three-token chain is replayed', async () => {
    const signedIn = await signIn()
    const first = signedIn.session.refreshToken as string
    const second = ((await (await refresh(first)).json()) as Json).refreshToken as string
    const third = ((await (await refresh(second)).json()) as Json).refreshToken as string
    expect(third).not.toBe(second)

    const replay = await refresh(first)
    expect(replay.status).toBe(401)
    expect(await replay.json()).toEqual({ error: 'invalid_refresh_token' })
    const family = await db.query(
      'SELECT revoked_at, revoked_reason FROM session_families ORDER BY created_at DESC LIMIT 1'
    )
    expect(family.rows[0]?.revoked_at).not.toBeNull()
    expect(family.rows[0]?.revoked_reason).toBe('refresh_reuse')
  })

  it('grants grace only once to the immediate predecessor and revokes on a second replay', async () => {
    const signedIn = await signIn()
    const first = signedIn.session.refreshToken as string
    const second = ((await (await refresh(first)).json()) as Json).refreshToken as string
    const third = ((await (await refresh(second)).json()) as Json).refreshToken as string

    const grace = await refresh(second)
    expect(grace.status).toBe(200)
    expect(((await grace.json()) as Json).refreshToken).toBe(third)

    const replay = await refresh(second)
    expect(replay.status).toBe(401)
    const family = await db.query(
      'SELECT revoked_at FROM session_families ORDER BY created_at DESC LIMIT 1'
    )
    expect(family.rows[0]?.revoked_at).not.toBeNull()
    expect((await refresh(third)).status).toBe(401)

    const audited = await db.query(
      "SELECT detail FROM audit_events WHERE kind = 'refresh_grace_replayed' ORDER BY id"
    )
    expect(audited.rows.map((row) => (row.detail as Json).outcome)).toEqual([
      'accepted',
      'rejected'
    ])
  })

  it('refuses a first host-key bind from a session older than ten minutes', async () => {
    const signedIn = await signIn()
    await db.query(
      "UPDATE sessions SET created_at = now() - interval '11 minutes' WHERE account_id = $1",
      [accountId]
    )
    const key = hostKeyPair()
    const response = await mint(signedIn.session, 'machine-unseen', proof(key, 'machine-unseen'))
    expect(response.status).toBe(403)
    expect(((await response.json()) as Json).error).toBe('recent_sign_in_required')
    const keys = await db.query('SELECT count(*)::int AS count FROM host_keys')
    expect(keys.rows[0]?.count).toBe(0)
  })

  it('invalidates access tokens on logout and password reset', async () => {
    const first = await signIn()
    expect(
      (await post('/v1/desktop/auth/logout', { refreshToken: first.session.refreshToken })).status
    ).toBe(204)
    expect(
      (await post('/v1/desktop/auth/capabilities', {}, bearer(first.session.accessToken))).status
    ).toBe(401)
    expect((await refresh(first.session.refreshToken)).status).toBe(401)

    clock += 30_000
    const second = await signIn()
    await db.withTransaction(async (tx) => {
      await updatePasswordHash(tx, accountId, passwordHash)
      await revokeFamiliesForAccount(tx, accountId, 'password_reset')
    })
    expect(
      (await post('/v1/desktop/auth/capabilities', {}, bearer(second.session.accessToken))).status
    ).toBe(401)
    expect((await refresh(second.session.refreshToken)).status).toBe(401)
  })

  it('answers an oversized body on every unauthenticated route with 413', async () => {
    const oversized = 'x'.repeat(1024 * 1024)
    const attempts: [string, string][] = [
      ['/v1/desktop/auth/refresh', 'application/json'],
      ['/v1/desktop/auth/session', 'application/json'],
      ['/v1/desktop/auth/authorize', 'application/x-www-form-urlencoded']
    ]
    for (const [path, contentType] of attempts) {
      const response = await app.request(path, {
        method: 'POST',
        headers: { 'content-type': contentType },
        body: oversized
      })
      expect(response.status).toBe(413)
      expect(await response.json()).toEqual({ error: 'payload_too_large' })
    }
  })

  it('resets back to a previously revoked key without a unique violation', async () => {
    const signedIn = await signIn()
    const first = hostKeyPair()
    const second = hostKeyPair()
    expect((await mint(signedIn.session, 'machine-1', proof(first, 'machine-1'))).status).toBe(200)
    expect(
      (await mint(signedIn.session, 'machine-1', proof(second, 'machine-1', { mode: 'reset' })))
        .status
    ).toBe(200)
    expect(
      (await mint(signedIn.session, 'machine-1', proof(first, 'machine-1', { mode: 'reset' })))
        .status
    ).toBe(200)
    expect((await mint(signedIn.session, 'machine-1', proof(first, 'machine-1'))).status).toBe(200)
  })

  it('does not burn a nonce when the first proof with it is forged', async () => {
    const signedIn = await signIn()
    const key = hostKeyPair()
    const nonce = randomBytes(12).toString('base64url')
    const valid = proof(key, 'machine-1', { nonce })
    const forged = { ...valid, signature: Buffer.alloc(64).toString('base64url') }
    const rejected = await mint(signedIn.session, 'machine-1', forged)
    expect(rejected.status).toBe(403)
    expect(((await rejected.json()) as Json).error).toBe('host_proof_invalid')

    const accepted = await mint(signedIn.session, 'machine-1', valid)
    expect(accepted.status).toBe(200)
  })

  it('does not answer concurrent first mints for one machine with a 500', async () => {
    const signedIn = await signIn()
    const key = hostKeyPair()
    const responses = await Promise.all([
      mint(signedIn.session, 'machine-race', proof(key, 'machine-race')),
      mint(signedIn.session, 'machine-race', proof(key, 'machine-race'))
    ])
    expect(responses.map((response) => response.status)).toEqual([200, 200])
    const keys = await db.query(
      'SELECT count(*)::int AS count FROM host_keys WHERE machine_id = $1',
      ['machine-race']
    )
    expect(keys.rows[0]?.count).toBe(1)
  })

  it('refuses a TOTP code whose step was already accepted', async () => {
    const params = authorizeParams()
    const { csrf } = await fetchPage(params)
    const code = totpAt(TOTP_SECRET, clock) as string
    expect((await postApproval(params, csrf as string, { totp: code })).status).toBe(302)
    expect((await postApproval(params, csrf as string, { totp: code })).status).toBe(401)
  })

  it('rejects a rotated-away refresh token at profile', async () => {
    const signedIn = await signIn()
    const first = signedIn.session.refreshToken as string
    const rotated = (await (await refresh(first)).json()) as Json
    const response = await post(
      '/v1/desktop/auth/profile',
      { refreshToken: first },
      bearer(rotated.accessToken)
    )
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: 'invalid_refresh_token' })
  })

  it('rejects an authorization code whose stored client is no longer allowed', async () => {
    const obtained = await obtainCode()
    await db.query("UPDATE auth_codes SET client_id = 'other-client' WHERE code_hash = $1", [
      sha256(obtained.code as string)
    ])
    const response = await exchange(obtained)
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'invalid_grant' })
  })

  it('revokes the family when a grace replay changes the user agent', async () => {
    const agent = { 'user-agent': 'kairo-desktop/1.0' }
    const signedIn = await signIn(agent)
    const first = signedIn.session.refreshToken as string
    const rotated = (await (await refresh(first, agent)).json()) as Json

    const mismatch = await refresh(first, { 'user-agent': 'someone-else/1.0' })
    expect(mismatch.status).toBe(401)
    const family = await db.query(
      'SELECT revoked_at FROM session_families ORDER BY created_at DESC LIMIT 1'
    )
    expect(family.rows[0]?.revoked_at).not.toBeNull()
    expect((await refresh(rotated.refreshToken as string, agent)).status).toBe(401)
  })

  it('prunes expired identity rows; audit retention is owner-only', async () => {
    await db.query(
      `INSERT INTO auth_codes (code_hash, account_id, client_id, code_challenge, redirect_uri, scope, expires_at)
       VALUES ($1, $2, 'orca-desktop', 'challenge', $3, 'openid', now() - interval '1 minute')`,
      [randomBytes(32), accountId, REDIRECT]
    )
    const family = await db.query(
      'INSERT INTO session_families (account_id) VALUES ($1) RETURNING id',
      [accountId]
    )
    await db.query(
      `INSERT INTO refresh_tokens (family_id, token_hash, token_ciphertext, created_at, expires_at, used_at)
       VALUES ($1, $2, $3, now() - interval '10 minutes', now() - interval '1 minute', now() - interval '5 minutes')`,
      [String(family.rows[0]?.id), randomBytes(32), sealSecret(encryptionKey, 'expired-token')]
    )
    await db.query(
      `INSERT INTO host_key_nonces (nonce, account_id, machine_id, used_at, expires_at)
       VALUES ($1, $2, 'machine-1', now() - interval '2 hours', now() - interval '1 hour')`,
      [randomBytes(12).toString('base64url'), accountId]
    )
    await db.query(
      "INSERT INTO audit_events (account_id, kind, created_at) VALUES ($1, 'old_event', now() - interval '100 days')",
      [accountId]
    )
    await db.query("INSERT INTO audit_events (account_id, kind) VALUES ($1, 'fresh_event')", [
      accountId
    ])

    const counts = await runRetention(db)
    expect(counts.authCodes).toBe(1)
    expect(counts.refreshTokens).toBe(1)
    expect(counts.hostKeyNonces).toBe(1)
    // The app's daily sweep never touches audit rows, even as the owner connection.
    expect((await db.query('SELECT count(*)::int AS count FROM audit_events')).rows[0]?.count).toBe(
      2
    )
    // The owner-run one-shot prunes them at the fixed 90-day retention.
    expect(await runAuditRetention(db)).toBe(1)
    expect((await db.query('SELECT count(*)::int AS count FROM audit_events')).rows[0]?.count).toBe(
      1
    )
    expect(
      (await db.query("SELECT count(*)::int AS count FROM audit_events WHERE kind = 'fresh_event'"))
        .rows[0]?.count
    ).toBe(1)
  })

  it('keeps tokens, codes, passwords and TOTP secrets out of logs', async () => {
    const signedIn = await signIn()
    const first = signedIn.session.refreshToken as string
    const rotated = (await (await refresh(first)).json()) as Json
    const key = hostKeyPair()
    const minted = (await (
      await mint(rotated, 'machine-1', proof(key, 'machine-1'))
    ).json()) as Json

    const joined = logs.join('\n')
    for (const secret of [
      PASSWORD,
      TOTP_SECRET,
      signedIn.code as string,
      signedIn.session.accessToken as string,
      signedIn.session.refreshToken as string,
      rotated.refreshToken as string,
      minted.connectorToken as string
    ]) {
      expect(joined).not.toContain(secret)
    }
  })
})
