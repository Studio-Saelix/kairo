import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { SigningKey, SigningKeys } from '../auth/signing-keys.js'
import { ACCESS_AUDIENCE, CONNECTOR_AUDIENCE, CONNECTOR_PURPOSE, SESSION_PURPOSE, loadSigningKeys, signJwt, verifyJwt } from '../auth/signing-keys.js'
import { hashPassword } from '../auth/password.js'
import { FailureBackoff } from '../auth/rate-limit.js'
import { decodeEncryptionKey, sealSecret } from '../auth/secret-box.js'
import { totpAt } from '../auth/totp.js'
import { parseConfig, type Config } from '../config.js'
import { latestVersion, loadMigrations, migrate } from '../db/migrate.js'
import { createDatabase, type Database } from '../db/pool.js'
import { createLogger, type Logger } from '../logger.js'
import { createApp } from '../server.js'
import { hostProofMessage } from './host-proof.js'
import { createIdentityRoutes } from './identity-service.js'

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

function hostKeyPair(): { privateKey: ReturnType<typeof generateKeyPairSync>['privateKey']; x: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const jwk = publicKey.export({ format: 'jwk' }) as { x: string }
  return { privateKey, x: jwk.x }
}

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
    admin = createDatabase(url.href, createLogger('error', () => {}))
    await admin.query(`CREATE SCHEMA ${schema}`)
    url.searchParams.set('options', `-c search_path=${schema},public`)
    db = createDatabase(url.href, createLogger('error', () => {}))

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
      'TRUNCATE audit_events, host_key_nonces, host_keys, refresh_tokens, session_families, sessions, auth_codes, machines, accounts RESTART IDENTITY CASCADE'
    )
    const inserted = await db.query(
      `INSERT INTO accounts (email, display_name, password_hash, totp_secret)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [EMAIL, 'Owner', passwordHash, sealSecret(encryptionKey, TOTP_SECRET)]
    )
    accountId = String(inserted.rows[0]?.id)
    clock = Date.now()
    logs = []
    const logger: Logger = createLogger('debug', (line) => logs.push(line))
    backoff = new FailureBackoff({ threshold: 3, baseDelayMs: 1_000, maxDelayMs: 60_000, now: () => clock })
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
    const response = await app.request(`/v1/desktop/auth/authorize?${params.toString()}`, { headers })
    const page = await response.text()
    const csrf = /name="csrf" value="([^"]*)"/.exec(page)?.[1]
    return { response, page, csrf }
  }

  async function postApproval(
    params: URLSearchParams,
    csrf: string,
    options: { decision?: string; email?: string; password?: string; totp?: string } = {}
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
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString()
    })
  }

  async function obtainCode(overrides: Record<string, string> = {}) {
    const verifier = randomBytes(32).toString('base64url')
    const params = authorizeParams({ code_challenge: base64urlSha256(verifier), ...overrides })
    const { response, page, csrf } = await fetchPage(params)
    expect(response.status).toBe(200)
    expect(csrf).toBeTruthy()
    const approval = await postApproval(params, csrf as string)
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
    overrides: Record<string, string> = {}
  ) {
    return post('/v1/desktop/auth/session', {
      code: obtained.code,
      codeVerifier: obtained.verifier,
      nonce: obtained.params.get('nonce'),
      redirectUri: obtained.params.get('redirect_uri'),
      state: obtained.params.get('state'),
      localProfileId: obtained.params.get('local_profile_id'),
      ...overrides
    })
  }

  async function signIn() {
    const obtained = await obtainCode()
    const response = await exchange(obtained)
    expect(response.status).toBe(200)
    const json = (await response.json()) as Json
    return { ...obtained, response, session: json }
  }

  function bearer(token: string): Record<string, string> {
    return { authorization: `Bearer ${token}` }
  }

  function refresh(refreshToken: string) {
    return post('/v1/desktop/auth/refresh', { refreshToken })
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
    expect(session.capabilities).toEqual({ flags: { 'connector.hostKey': true }, refreshedAt: expect.any(Number) })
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
    expect(page).toMatch(/class="code">[A-Z2-9]{4}-[A-Z2-9]{4}</)
  })

  it('rejects a wrong PKCE verifier', async () => {
    const obtained = await obtainCode()
    const response = await exchange(obtained, { codeVerifier: randomBytes(32).toString('base64url') })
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
    const mismatches: Array<Record<string, string>> = [
      { redirectUri: 'http://127.0.0.1:49153/auth/callback' },
      { state: 'other-state' },
      { nonce: 'other-nonce' },
      { localProfileId: 'other-profile' }
    ]
    for (const mismatch of mismatches) {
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
    for (const redirect of ['https://evil.test/auth/callback', 'http://127.0.0.1:1/other', 'http://localhost:49152/auth/callback']) {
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
    const cookie = signedIn.approval.headers.get('set-cookie')?.split(';')[0]
    expect(cookie).toBeTruthy()
    const { response, page } = await fetchPage(authorizeParams(), { cookie: cookie as string })
    expect(response.status).toBe(200)
    expect(response.headers.get('location')).toBeNull()
    expect(page).toContain('Approve sign-in')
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
    const forge = (options: { audience?: string; purpose?: string; issuer?: string; now?: number }) =>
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

    const tokens = [
      foreignToken.token,
      (await forge({ now: clock - 3_600_000 })).token,
      expiredByOwner.token,
      wrongAudience.token,
      `${signedIn.session.accessToken.slice(0, -2)}xx`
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

    const machine = await db.query('SELECT last_seen_at FROM machines WHERE account_id = $1 AND machine_id = $2', [
      accountId,
      'machine-1'
    ])
    expect(machine.rows[0]?.last_seen_at).not.toBeNull()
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

  it('refuses a host-key reset without a fresh sign-in and accepts it after one', async () => {
    const signedIn = await signIn()
    const first = hostKeyPair()
    const replacement = hostKeyPair()
    expect((await mint(signedIn.session, 'machine-1', proof(first, 'machine-1'))).status).toBe(200)

    await db.query("UPDATE accounts SET last_login_at = now() - interval '1 hour' WHERE id = $1", [accountId])
    const stale = await mint(signedIn.session, 'machine-1', proof(replacement, 'machine-1', { mode: 'reset' }))
    expect(stale.status).toBe(403)
    expect(((await stale.json()) as Json).error).toBe('recent_sign_in_required')

    await db.query('UPDATE accounts SET last_login_at = now() WHERE id = $1', [accountId])
    const reset = await mint(signedIn.session, 'machine-1', proof(replacement, 'machine-1', { mode: 'reset' }))
    expect(reset.status).toBe(200)
    expect((await mint(signedIn.session, 'machine-1', proof(replacement, 'machine-1'))).status).toBe(200)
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

    const capabilities = await post('/v1/desktop/auth/capabilities', {}, bearer(session.accessToken))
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
    expect(((await profile.json()) as Json).cloud.displayName).toBe('Renamed Owner')

    const unknownOrg = await post('/v1/desktop/auth/org', { orgId: 'org-unknown' }, bearer(session.accessToken))
    expect(unknownOrg.status).toBe(404)
    expect(await unknownOrg.json()).toEqual({ error: 'unknown_org' })

    const org = await post('/v1/desktop/auth/org', { orgId: 'org-1' }, bearer(session.accessToken))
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
    const accepted = await rotationApp.request('/v1/desktop/auth/capabilities', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...bearer(signedByOld.token) },
      body: '{}'
    })
    expect(accepted.status).toBe(200)

    rotationClock += 120_000
    const after = (await (await rotationApp.request('/.well-known/jwks.json')).json()) as Json
    expect(after.keys.map((key: Json) => key.kid)).toEqual(['new'])
  })

  it('keeps tokens, codes, passwords and TOTP secrets out of logs', async () => {
    const signedIn = await signIn()
    const first = signedIn.session.refreshToken as string
    const rotated = (await (await refresh(first)).json()) as Json
    const key = hostKeyPair()
    const minted = (await (await mint(signedIn.session, 'machine-1', proof(key, 'machine-1'))).json()) as Json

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
