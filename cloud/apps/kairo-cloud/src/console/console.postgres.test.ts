import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  ACCESS_AUDIENCE,
  SESSION_PURPOSE,
  loadSigningKeys,
  signJwt,
  type SigningKeys
} from '../auth/signing-keys.js'
import { hashPassword } from '../auth/password.js'
import { decodeEncryptionKey, sealSecret } from '../auth/secret-box.js'
import { base32Encode, totpAt } from '../auth/totp.js'
import { parseConfig, type Config } from '../config.js'
import { latestVersion, loadMigrations, migrate } from '../db/migrate.js'
import { createDatabase, type Database } from '../db/pool.js'
import { createLogger } from '../logger.js'
import { createApp } from '../server.js'
import { createArtifactBlobStore } from '../artifacts/artifact-blob-store.js'
import { newArtifactSlug } from '../artifacts/artifact-slug.js'
import { hostProofMessage } from '../identity/host-proof.js'
import { createIdentityRoutes } from '../identity/identity-service.js'
import { createSessionFamily } from '../identity/identity-store.js'
import { runRetention } from '../maintenance/retention.js'
import { CONSOLE_CSP } from './console-page.js'
import { createConsoleRoutes } from './console-service.js'

const databaseUrl = process.env.TEST_DATABASE_URL
const ISSUER = 'http://127.0.0.1:8080'
const ARTIFACTS = 'http://127.0.0.1:8081'
const PASSWORD = 'correct horse battery staple'
// Why: compute the made-up seeds so secret scanners do not read them as credentials.
const SECRET_A = base32Encode(Buffer.from('example console account a'))
const SECRET_B = base32Encode(Buffer.from('example console account b'))
const ACCOUNT_A_ID = randomUUID()
const ACCOUNT_B_ID = randomUUID()
const DESIGN_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
const silent = createLogger('error', () => {})

function p256Material(): string {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  return privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
}

function sha256(value: string | Buffer): Buffer {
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

type Json = Record<string, any>

describe.skipIf(!databaseUrl)('console against PostgreSQL', () => {
  const schema = `kairo_console_test_${randomBytes(6).toString('hex')}`
  let admin: Database
  let db: Database
  let config: Config
  let baseEnv: Record<string, string>
  let keys: SigningKeys
  let encryptionKey: Buffer
  let passwordHash: string
  let blobs: ReturnType<typeof createArtifactBlobStore>
  let root: string
  let app: ReturnType<typeof createApp>
  let expectedMigration: number
  let clock: number
  let accountA: string
  let accountB: string

  const withHost = (host: string, init: RequestInit = {}): RequestInit => ({
    ...init,
    headers: { host, ...((init.headers as Record<string, string> | undefined) ?? {}) }
  })

  const request = async (path: string, init: RequestInit = {}): Promise<Response> =>
    app.request(new URL(path, ISSUER), withHost('127.0.0.1:8080', init))

  const authHost = async (path: string, init: RequestInit = {}): Promise<Response> =>
    app.request(new URL(path, ISSUER), withHost('127.0.0.1:8081', init))

  const cookieHeader = (response: Response): string =>
    response.headers
      .getSetCookie()
      .map((raw) => raw.split(';')[0] ?? '')
      .filter((pair) => !pair.endsWith('='))
      .join('; ')

  async function seedAccount(email: string, secret: string, id: string): Promise<string> {
    const inserted = await db.query(
      `INSERT INTO accounts (id, email, display_name, password_hash, totp_secret)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [id, email, email.split('@')[0], passwordHash, sealSecret(encryptionKey, secret)]
    )
    return String(inserted.rows[0]?.id)
  }

  function freshTotp(secret: string): string {
    clock += 30_000
    return totpAt(secret, clock) as string
  }

  type SignedIn = { cookie: string; csrf: string; callback: Response }

  // A scheduled rotation returns the replacement cookie; keep the client's copy current.
  function adoptCookie(signed: SignedIn, response: Response): void {
    const raw = response.headers
      .getSetCookie()
      .find((value) => value.startsWith('__Host-kairo-console='))
    if (!raw) return
    const pair = raw.split(';')[0] as string
    if (!pair.endsWith('=')) signed.cookie = pair
  }

  async function sessionGet(
    signed: SignedIn,
    path: string,
    init: RequestInit = {}
  ): Promise<Response> {
    const response = await request(path, {
      ...init,
      headers: {
        ...((init.headers as Record<string, string> | undefined) ?? {}),
        cookie: signed.cookie
      }
    })
    adoptCookie(signed, response)
    return response
  }

  function buildApp(overrides: Config = config): ReturnType<typeof createApp> {
    const logger = createLogger('error', () => {})
    return createApp({
      version: 'test',
      db,
      expectedMigration,
      logger,
      identity: createIdentityRoutes({ db, logger, config: overrides, keys, encryptionKey, now: () => clock }),
      console: createConsoleRoutes({
        db,
        logger,
        config: overrides,
        encryptionKey,
        expectedMigration,
        blobs,
        now: () => clock
      }),
      hosts: {
        identity: new URL(ISSUER).host,
        artifacts: new URL(ARTIFACTS).host,
        trustedProxyHops: 0
      }
    })
  }

  type ConsoleAuthorize = {
    callbackPath: string
    code: string
    state: string
    nonce: string
    verifier: string
    loginCookie: string
  }

  async function authorizeConsole(email: string, secret: string): Promise<ConsoleAuthorize> {
    clock += 30_000
    const start = await request('/admin/login')
    expect(start.status).toBe(302)
    const loginCookie = cookieHeader(start)
    const location = start.headers.get('location') as string
    expect(location).toContain('/v1/desktop/auth/authorize?')
    const authorizeUrl = new URL(location)

    const page = await request(authorizeUrl.pathname + authorizeUrl.search, {
      headers: { cookie: loginCookie }
    })
    expect(page.status).toBe(200)
    const csrf = /name="csrf" value="([^"]*)"/.exec(await page.text())?.[1]
    expect(csrf).toBeTruthy()

    const form = new URLSearchParams()
    for (const [key, value] of authorizeUrl.searchParams) form.set(key, value)
    form.set('csrf', csrf as string)
    form.set('decision', 'approve')
    form.set('email', email)
    form.set('password', PASSWORD)
    form.set('totp', totpAt(secret, clock) as string)
    const approval = await request('/v1/desktop/auth/authorize', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        cookie: loginCookie
      },
      body: form.toString()
    })
    expect(approval.status).toBe(302)
    const callbackUrl = new URL(approval.headers.get('location') as string)
    const raw = decodeURIComponent((loginCookie.split('=').slice(1).join('=')))
    const [payload] = raw.split('.')
    const parsed = JSON.parse(Buffer.from(payload as string, 'base64url').toString('utf8'))
    return {
      callbackPath: callbackUrl.pathname + callbackUrl.search,
      code: callbackUrl.searchParams.get('code') as string,
      state: parsed.state as string,
      nonce: parsed.nonce as string,
      verifier: parsed.verifier as string,
      loginCookie
    }
  }

  async function consoleSignIn(email: string, secret: string): Promise<SignedIn> {
    const authorized = await authorizeConsole(email, secret)
    const callback = await request(authorized.callbackPath, {
      headers: { cookie: authorized.loginCookie }
    })
    expect(callback.status).toBe(303)
    const signed: SignedIn = { cookie: cookieHeader(callback), csrf: '', callback }
    const shell = await sessionGet(signed, '/admin')
    expect(shell.status).toBe(200)
    const token = /<meta name="csrf-token" content="([^"]*)">/.exec(await shell.text())?.[1]
    expect(token).toBeTruthy()
    signed.csrf = token as string
    return signed
  }

  function action(
    signed: SignedIn,
    path: string,
    options: { totp?: string; origin?: string | null; token?: string | null } = {}
  ): Promise<Response> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      cookie: signed.cookie
    }
    if (options.origin !== null) headers.origin = options.origin ?? ISSUER
    if (options.token !== null) headers['x-kairo-csrf'] = options.token ?? signed.csrf
    return request(path, {
      method: 'POST',
      headers,
      body: JSON.stringify(options.totp === undefined ? {} : { totp: options.totp })
    }).then((response) => {
      adoptCookie(signed, response)
      return response
    })
  }

  async function insertArtifact(accountId: string, slug: string, title: string): Promise<void> {
    await db.query(
      `INSERT INTO artifacts
         (account_id, slug, title, original_file_name, source_content_type, byte_size, expires_at)
       VALUES ($1, $2, $3, 'note.html', 'text/html', 5, now() + interval '1 day')`,
      [accountId, slug, title]
    )
    await blobs.write(
      { accountId, slug, version: 1 },
      { source: '<p>source</p>', page: '<p>page</p>' }
    )
  }

  async function insertMachine(accountId: string, machineId: string): Promise<void> {
    await db.query('INSERT INTO machines (account_id, machine_id) VALUES ($1, $2)', [
      accountId,
      machineId
    ])
  }

  beforeAll(async () => {
    const url = new URL(databaseUrl as string)
    admin = createDatabase(url.href, silent)
    await admin.query(`CREATE SCHEMA ${schema}`)
    url.searchParams.set('options', `-c search_path=${schema},public`)
    db = createDatabase(url.href, silent)
    await migrate(db, loadMigrations())
    expectedMigration = latestVersion(loadMigrations())

    const material = p256Material()
    const encryptionKeyBase64 = randomBytes(32).toString('base64')
    baseEnv = {
      PUBLIC_BASE_URL: ISSUER,
      KAIRO_ARTIFACTS_PUBLIC_URL: ARTIFACTS,
      DATABASE_URL: databaseUrl as string,
      SESSION_SIGNING_KEY: material,
      SESSION_SIGNING_KEY_ID: 'test-1',
      TOKEN_ENCRYPTION_KEY: encryptionKeyBase64,
      AUTH_ALLOWED_CLIENT_IDS: 'orca-desktop,kairo-console',
      CONSOLE_OPERATOR_ACCOUNT_IDS: ACCOUNT_A_ID
    }
    config = parseConfig(baseEnv)
    keys = loadSigningKeys({ kid: 'test-1', material }, undefined)
    encryptionKey = decodeEncryptionKey(encryptionKeyBase64)
    passwordHash = await hashPassword(PASSWORD)
    root = await mkdtemp(join(tmpdir(), 'kairo-console-'))
    blobs = createArtifactBlobStore(root)
  }, 60_000)

  afterAll(async () => {
    await db?.close()
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await admin?.close()
    if (root !== undefined) await rm(root, { recursive: true, force: true })
  })

  beforeEach(async () => {
    await db.query(
      `TRUNCATE console_sessions, artifact_idempotency, artifact_edit_tokens, artifacts,
         audit_events, deliveries, host_triggers, host_bots, connector_hosts,
         github_installations, github_links, github_app_settings, host_key_nonces, host_keys,
         refresh_tokens, session_families, sessions, auth_codes, machines, accounts
       RESTART IDENTITY CASCADE`
    )
    clock = Date.now()
    accountA = await seedAccount('a@example.test', SECRET_A, ACCOUNT_A_ID)
    accountB = await seedAccount('b@example.test', SECRET_B, ACCOUNT_B_ID)
    app = buildApp()
    for (const entry of await readdir(root).catch(() => [])) {
      await rm(join(root, entry), { recursive: true, force: true })
    }
  })

  it('signs in through the console client and creates a revocable server session', async () => {
    const page = await request('/admin')
    expect(page.status).toBe(302)
    expect(page.headers.get('location')).toBe('/admin/login')
    expect(page.headers.get('cache-control')).toBe('no-store')

    const api = await request('/admin/api/hosts')
    expect(api.status).toBe(401)
    expect(await api.json()).toEqual({ error: 'unauthorized' })
    expect(api.headers.get('cache-control')).toBe('no-store')

    const signed = await consoleSignIn('a@example.test', SECRET_A)
    expect(signed.callback.headers.get('location')).toBe('/admin')
    const setCookie = signed.callback.headers
      .getSetCookie()
      .find((value) => value.startsWith('__Host-kairo-console=')) as string
    expect(setCookie).toMatch(/HttpOnly/)
    expect(setCookie).toMatch(/SameSite=Strict/)
    expect(setCookie).toMatch(/Path=\//)
    expect(setCookie).toMatch(/Secure/)
    expect(setCookie).not.toMatch(/Domain=/i)

    const rows = await db.query(
      'SELECT account_id, family_id, revoked_at, expires_at FROM console_sessions'
    )
    expect(rows.rows).toHaveLength(1)
    expect(String(rows.rows[0]?.account_id)).toBe(accountA)
    expect(rows.rows[0]?.family_id).not.toBeNull()
    expect(rows.rows[0]?.revoked_at).toBeNull()

    const shell = await sessionGet(signed, '/admin')
    expect(shell.status).toBe(200)
    expect(shell.headers.get('content-security-policy')).toBe(DESIGN_CSP)
    expect(shell.headers.get('cache-control')).toBe('no-store')
    expect(shell.headers.get('referrer-policy')).toBe('no-referrer')
    const shellHtml = await shell.text()
    expect(shellHtml).toContain('a@example.test')
    expect(shellHtml).toMatch(/meta name="csrf-token" content="[^"]+"/)

    const hosts = await sessionGet(signed, '/admin/api/hosts')
    expect(hosts.status).toBe(200)
    expect(await hosts.json()).toEqual({ hosts: [] })
  })

  it('allows exactly one same-origin callback for the console client', async () => {
    const params = (overrides: Record<string, string> = {}): URLSearchParams =>
      new URLSearchParams({
        client_id: 'kairo-console',
        response_type: 'code',
        redirect_uri: `${ISSUER}/admin/callback`,
        scope: 'openid profile',
        nonce: 'console-nonce',
        state: 'console-state',
        code_challenge: 'A'.repeat(43),
        code_challenge_method: 'S256',
        local_profile_id: 'console',
        ...overrides
      })

    const valid = await request(`/v1/desktop/auth/authorize?${params().toString()}`)
    expect(valid.status).toBe(200)

    const foreign = await request(
      `/v1/desktop/auth/authorize?${params({ redirect_uri: 'https://evil.test/admin/callback' }).toString()}`
    )
    expect(foreign.status).toBe(400)
    expect(foreign.headers.get('location')).toBeNull()

    const withQuery = await request(
      `/v1/desktop/auth/authorize?${params({ redirect_uri: `${ISSUER}/admin/callback?x=1` }).toString()}`
    )
    expect(withQuery.status).toBe(400)

    const desktopOnConsoleCallback = await request(
      `/v1/desktop/auth/authorize?${params({ client_id: 'orca-desktop' }).toString()}`
    )
    expect(desktopOnConsoleCallback.status).toBe(400)

    const consoleOnLoopback = await request(
      `/v1/desktop/auth/authorize?${params({
        redirect_uri: 'http://127.0.0.1:49152/auth/callback'
      }).toString()}`
    )
    expect(consoleOnLoopback.status).toBe(400)
  })

  it('ends the session on sign-out, family revocation and account disable', async () => {
    let signed = await consoleSignIn('a@example.test', SECRET_A)
    const out = await action(signed, '/admin/sign-out')
    expect(out.status).toBe(204)
    expect((await sessionGet(signed, '/admin')).status).toBe(302)
    expect(
      (await sessionGet(signed, '/admin/api/hosts')).status
    ).toBe(401)

    signed = await consoleSignIn('a@example.test', SECRET_A)
    await db.query('UPDATE session_families SET revoked_at = now()')
    expect((await sessionGet(signed, '/admin')).status).toBe(302)
    expect(
      (await sessionGet(signed, '/admin/api/hosts')).status
    ).toBe(401)

    signed = await consoleSignIn('a@example.test', SECRET_A)
    await db.query('UPDATE accounts SET disabled_at = now() WHERE id = $1', [accountA])
    expect((await sessionGet(signed, '/admin')).status).toBe(302)
    expect(
      (await sessionGet(signed, '/admin/api/hosts')).status
    ).toBe(401)
  })

  it('rejects a missing CSRF token or a foreign Origin without running the action', async () => {
    const signed = await consoleSignIn('a@example.test', SECRET_A)
    const slug = newArtifactSlug()
    await insertArtifact(accountA, slug, 'keep me')
    const totp = freshTotp(SECRET_A)

    const noToken = await action(signed, `/admin/api/artifacts/${slug}/delete`, {
      totp,
      token: null
    })
    expect(noToken.status).toBe(403)
    expect(await noToken.json()).toEqual({ error: 'csrf' })

    const noOrigin = await action(signed, `/admin/api/artifacts/${slug}/delete`, {
      totp,
      origin: null
    })
    expect(noOrigin.status).toBe(403)

    const foreign = await action(signed, `/admin/api/artifacts/${slug}/delete`, {
      totp,
      origin: 'https://evil.test'
    })
    expect(foreign.status).toBe(403)
    expect(await foreign.json()).toEqual({ error: 'csrf' })

    const row = await db.query('SELECT deleted_at FROM artifacts WHERE slug = $1', [slug])
    expect(row.rows[0]?.deleted_at).toBeNull()
    expect(await blobs.readPage({ accountId: accountA, slug, version: 1 })).not.toBeNull()
    const audit = await db.query(
      "SELECT count(*)::int AS n FROM audit_events WHERE kind = 'console_artifact_deleted'"
    )
    expect(audit.rows[0]?.n).toBe(0)
  })

  it('requires a fresh TOTP for both actions and refuses a stale one', async () => {
    const signed = await consoleSignIn('a@example.test', SECRET_A)
    const slug = newArtifactSlug()
    await insertArtifact(accountA, slug, 'delete me')
    await insertMachine(accountA, 'machine-a')
    await db.query(
      "INSERT INTO host_keys (account_id, machine_id, public_key) VALUES ($1, 'machine-a', 'key-a')",
      [accountA]
    )

    const noTotp = await action(signed, `/admin/api/artifacts/${slug}/delete`)
    expect(noTotp.status).toBe(403)
    expect(await noTotp.json()).toEqual({ error: 'step_up_required' })

    const stale = totpAt(SECRET_A, clock - 10 * 60_000) as string
    const staleDelete = await action(
      signed,
      `/admin/api/artifacts/${slug}/delete`,
      { totp: stale }
    )
    expect(staleDelete.status).toBe(403)
    expect(await staleDelete.json()).toEqual({ error: 'step_up_invalid' })

    const staleRevoke = await action(
      signed,
      '/admin/api/machines/machine-a/revoke',
      { totp: stale }
    )
    expect(staleRevoke.status).toBe(403)
    expect(
      (await db.query('SELECT deleted_at FROM artifacts WHERE slug = $1', [slug])).rows[0]
        ?.deleted_at
    ).toBeNull()
    expect(
      (await db.query("SELECT revoked_at FROM machines WHERE machine_id = 'machine-a'")).rows[0]
        ?.revoked_at
    ).toBeNull()

    const deleted = await action(
      signed,
      `/admin/api/artifacts/${slug}/delete`,
      { totp: freshTotp(SECRET_A) }
    )
    expect(deleted.status).toBe(200)
    expect(await deleted.json()).toEqual({ deleted: true, slug })
    expect(
      (await db.query('SELECT deleted_at FROM artifacts WHERE slug = $1', [slug])).rows[0]
        ?.deleted_at
    ).not.toBeNull()
    expect(await blobs.readPage({ accountId: accountA, slug, version: 1 })).toBeNull()

    const second = await action(
      signed,
      `/admin/api/artifacts/${slug}/delete`,
      { totp: freshTotp(SECRET_A) }
    )
    expect(second.status).toBe(404)
    expect(await second.json()).toEqual({ error: 'artifact_not_found' })

    await insertMachine(accountA, 'machine-b')
    const totp = freshTotp(SECRET_A)
    const revoked = await action(
      signed,
      '/admin/api/machines/machine-a/revoke',
      { totp }
    )
    expect(revoked.status).toBe(200)
    expect(await revoked.json()).toEqual({ revoked: true, machineId: 'machine-a' })
    expect(
      (await db.query("SELECT revoked_at FROM machines WHERE machine_id = 'machine-a'")).rows[0]
        ?.revoked_at
    ).not.toBeNull()
    expect(
      (await db.query("SELECT revoked_at FROM host_keys WHERE machine_id = 'machine-a'")).rows[0]
        ?.revoked_at
    ).not.toBeNull()

    // The same step cannot authorise a second action, even for a different machine.
    const replay = await action(
      signed,
      '/admin/api/machines/machine-b/revoke',
      { totp }
    )
    expect(replay.status).toBe(403)
    expect(await replay.json()).toEqual({ error: 'step_up_invalid' })
    expect(
      (await db.query("SELECT revoked_at FROM machines WHERE machine_id = 'machine-b'")).rows[0]
        ?.revoked_at
    ).toBeNull()
  })

  it('revoked machine cannot mint a connector token', async () => {
    const signed = await consoleSignIn('a@example.test', SECRET_A)
    const access = await signJwt(keys, {
      audience: ACCESS_AUDIENCE,
      purpose: SESSION_PURPOSE,
      subject: accountA,
      issuer: ISSUER,
      expiresInSeconds: 300,
      now: clock
    })
    await db.withTransaction((tx) =>
      createSessionFamily(tx, {
        accountId: accountA,
        refreshTokenHash: sha256(randomBytes(8)),
        refreshTokenCiphertext: Buffer.from([0]),
        refreshExpiresInSeconds: 3600,
        accessJti: access.jti,
        accessExpiresAt: new Date(access.expiresAt),
        userAgent: null,
        ip: null
      })
    )
    const key = hostKeyPair()
    const proof = (machineId: string, nonce: string): Json => ({
      publicKey: key.x,
      signedAt: clock,
      nonce,
      signature: sign(
        null,
        Buffer.from(
          hostProofMessage({
            userId: accountA,
            machineId,
            publicKey: key.x,
            signedAt: clock,
            nonce,
            mode: 'mint'
          })
        ),
        key.privateKey
      ).toString('base64url')
    })
    const mint = (machineId: string): Promise<Response> =>
      request('/v1/desktop/auth/connector-token', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${access.token}`
        },
        body: JSON.stringify({
          machineId,
          hostKey: proof(machineId, randomBytes(12).toString('base64url'))
        })
      })

    expect((await mint('machine-a')).status).toBe(200)
    const revoked = await action(
      signed,
      '/admin/api/machines/machine-a/revoke',
      { totp: freshTotp(SECRET_A) }
    )
    expect(revoked.status).toBe(200)
    const after = await mint('machine-a')
    expect(after.status).toBe(403)
    expect(((await after.json()) as Json).error).toBe('machine_mismatch')
  })

  it('never lets one account read another account rows through any endpoint', async () => {
    await insertMachine(accountA, 'machine-a')
    await insertMachine(accountB, 'machine-b')
    for (const [accountId, machineId, hostName, botId, botName, member, event, kind, payload] of [
      [accountA, 'machine-a', 'host-alpha', 'bot-a', 'alpha-bot', 'member-a-secret', 'pr_opened', 'alpha_delivery_kind', 'alpha-delivery-payload'],
      [accountB, 'machine-b', 'host-beta', 'bot-b', 'beta-bot', 'member-b-secret', 'beta_event', 'beta_delivery_kind', 'beta-delivery-payload']
    ] as const) {
      await db.query(
        `INSERT INTO connector_hosts (account_id, machine_id, hello_rev, hello_received_at, hello, last_poll_at)
         VALUES ($1, $2, 1, now(), $3::jsonb, now())`,
        [accountId, machineId, JSON.stringify({ hostName, platform: 'linux', runtime: 'serve', orcaVersion: '1.0.0', ownerName: 'Owner' })]
      )
      await db.query(
        `INSERT INTO host_bots (account_id, machine_id, bot_id, record)
         VALUES ($1, $2, $3, $4::jsonb)`,
        [accountId, machineId, botId, JSON.stringify({ id: botId, name: botName, agent: 'claude', paused: false, members: [member] })]
      )
      await db.query(
        `INSERT INTO host_triggers (account_id, machine_id, trigger_id, automation_id, source, event, rule)
         VALUES ($1, $2, $3, $4, 'github', $5, $6::jsonb)`,
        [accountId, machineId, `trigger-${botId}`, `automation-${botId}`, event, JSON.stringify({ id: `trigger-${botId}`, source: 'github', event, from: [member] })]
      )
      await db.query(
        `INSERT INTO deliveries
           (account_id, machine_id, conversation_key, seq, kind, dedupe_key, payload, state, expires_at, settled_at)
         VALUES ($1, $2, $3, 1, $4, $5, $6::jsonb, 'done', now() + interval '1 hour', now())`,
        [accountId, machineId, `conversation-${machineId}`, kind, `dedupe-${machineId}`, JSON.stringify({ secret: payload })]
      )
      await db.query(
        `INSERT INTO github_links (account_id, github_user_id, login) VALUES ($1, $2, $3)`,
        [accountId, accountId === accountA ? 1001 : 1002, accountId === accountA ? 'github-a' : 'github-b']
      )
      await db.query(
        `INSERT INTO github_installations
           (installation_id, account_id, github_user_id, target_type, target_login)
         VALUES ($1, $2, $3, 'Organization', $4)`,
        [accountId === accountA ? 9001 : 9002, accountId, accountId === accountA ? 1001 : 1002, accountId === accountA ? 'target-a' : 'target-b']
      )
      await db.query(
        'INSERT INTO audit_events (account_id, kind) VALUES ($1, $2)',
        [accountId, accountId === accountA ? 'alpha_audit' : 'beta_audit']
      )
    }
    await insertArtifact(accountA, newArtifactSlug(), 'alpha-artifact')
    await insertArtifact(accountB, newArtifactSlug(), 'beta-artifact')

    const signed = await consoleSignIn('a@example.test', SECRET_A)
    const endpoints = [
      '/admin/api/hosts',
      '/admin/api/bots',
      '/admin/api/github',
      '/admin/api/deliveries',
      '/admin/api/artifacts',
      '/admin/api/audit',
      '/admin/api/readiness'
    ]
    const foreignMarkers = [
      'machine-b',
      'host-beta',
      'beta-bot',
      'member-b-secret',
      'beta_event',
      'beta_delivery_kind',
      'beta-delivery-payload',
      'github-b',
      'target-b',
      'beta_audit',
      'beta-artifact'
    ]
    for (const path of endpoints) {
      const response = await sessionGet(signed, path)
      expect(response.status, path).toBe(200)
      const text = await response.text()
      for (const marker of foreignMarkers) expect(text, `${path} leaked ${marker}`).not.toContain(marker)
      // Member lists and delivery payloads are never part of any response.
      expect(text, path).not.toContain('member-a-secret')
      expect(text, path).not.toContain('alpha-delivery-payload')
    }

    expect(await (await sessionGet(signed, '/admin/api/hosts')).text()).toContain('machine-a')
    expect(await (await sessionGet(signed, '/admin/api/bots')).text()).toContain('alpha-bot')
    expect(await (await sessionGet(signed, '/admin/api/github')).text()).toContain('github-a')
    expect(await (await sessionGet(signed, '/admin/api/deliveries')).text()).toContain('alpha_delivery_kind')
    expect(await (await sessionGet(signed, '/admin/api/audit')).text()).toContain('alpha_audit')
  })

  it('audits both actions by kind without payloads', async () => {
    const signed = await consoleSignIn('a@example.test', SECRET_A)
    const slug = newArtifactSlug()
    await insertArtifact(accountA, slug, 'audited')
    await insertMachine(accountA, 'machine-a')

    expect(
      (await action(signed, `/admin/api/artifacts/${slug}/delete`, { totp: freshTotp(SECRET_A) })).status
    ).toBe(200)
    expect(
      (await action(signed, '/admin/api/machines/machine-a/revoke', { totp: freshTotp(SECRET_A) })).status
    ).toBe(200)

    const rows = await db.query(
      `SELECT kind, detail FROM audit_events
        WHERE account_id = $1 AND kind LIKE 'console_%'
        ORDER BY id`,
      [accountA]
    )
    const kinds = rows.rows.map((row) => String(row.kind))
    expect(kinds).toContain('console_artifact_deleted')
    expect(kinds).toContain('console_machine_revoked')
    for (const row of rows.rows) {
      expect(row.detail).toEqual({})
      const serialized = JSON.stringify(row.detail)
      expect(serialized).not.toContain(slug)
      expect(serialized).not.toContain('machine-a')
    }
  })

  it('refuses a console code at the desktop session endpoint and mints nothing', async () => {
    const authorized = await authorizeConsole('a@example.test', SECRET_A)
    const response = await request('/v1/desktop/auth/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: authorized.code,
        codeVerifier: authorized.verifier,
        nonce: authorized.nonce,
        redirectUri: `${ISSUER}/admin/callback`,
        state: authorized.state,
        localProfileId: 'console'
      })
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'invalid_grant' })
    for (const table of ['session_families', 'refresh_tokens', 'sessions', 'console_sessions']) {
      const counted = await db.query(`SELECT count(*)::int AS n FROM ${table}`)
      expect(counted.rows[0]?.n, table).toBe(0)
    }
  })

  const consoleCookieOf = (response: Response): string | undefined =>
    response.headers
      .getSetCookie()
      .find((value) => value.startsWith('__Host-kairo-console='))

  const storedTokenHash = async (): Promise<string> =>
    String(
      (await db.query("SELECT encode(token_hash, 'hex') AS hash FROM console_sessions")).rows[0]
        ?.hash
    )

  it('accepts eight concurrent requests carrying one cookie without rotating it', async () => {
    const signed = await consoleSignIn('a@example.test', SECRET_A)
    const before = await storedTokenHash()
    const responses = await Promise.all(
      Array.from({ length: 8 }, () =>
        request('/admin/api/hosts', { headers: { cookie: signed.cookie } })
      )
    )
    expect(responses.map((response) => response.status)).toEqual(Array(8).fill(200))
    expect(responses.filter((response) => consoleCookieOf(response) !== undefined)).toHaveLength(0)
    expect(await storedTokenHash()).toBe(before)
  })

  it('rotates once for a fan-out after the interval and serves the rest from the grace', async () => {
    const signed = await consoleSignIn('a@example.test', SECRET_A)
    const oldCookie = signed.cookie
    await db.query(
      `UPDATE console_sessions SET token_issued_at = now() - interval '11 minutes'
        WHERE account_id = $1`,
      [accountA]
    )
    const responses = await Promise.all(
      Array.from({ length: 8 }, () =>
        request('/admin/api/hosts', { headers: { cookie: oldCookie } })
      )
    )
    expect(responses.map((response) => response.status)).toEqual(Array(8).fill(200))
    const issued = responses
      .map(consoleCookieOf)
      .filter((value): value is string => value !== undefined)
    expect(issued).toHaveLength(1)
    const newCookie = (issued[0] as string).split(';')[0] as string

    const current = await request('/admin/api/hosts', { headers: { cookie: newCookie } })
    expect(current.status).toBe(200)
    expect(consoleCookieOf(current)).toBeUndefined()
    // The previous value is still accepted inside the grace and does not rotate again.
    const previous = await request('/admin/api/hosts', { headers: { cookie: oldCookie } })
    expect(previous.status).toBe(200)
    expect(consoleCookieOf(previous)).toBeUndefined()

    const lifetime = await db.query(
      `SELECT extract(epoch FROM expires_at - created_at)::int AS seconds
         FROM console_sessions WHERE account_id = $1`,
      [accountA]
    )
    expect(lifetime.rows[0]?.seconds).toBe(12 * 60 * 60)
  })

  it('refuses a previous token past the grace and revokes the session on a second replay', async () => {
    const signed = await consoleSignIn('a@example.test', SECRET_A)
    const oldCookie = signed.cookie
    await db.query(
      `UPDATE console_sessions SET token_issued_at = now() - interval '11 minutes'
        WHERE account_id = $1`,
      [accountA]
    )
    const rotated = await sessionGet(signed, '/admin/api/hosts')
    expect(rotated.status).toBe(200)
    expect(signed.cookie).not.toBe(oldCookie)

    await db.query(
      `UPDATE console_sessions SET previous_token_valid_until = now() - interval '1 second'
        WHERE account_id = $1`,
      [accountA]
    )
    const firstReplay = await request('/admin/api/hosts', { headers: { cookie: oldCookie } })
    expect(firstReplay.status).toBe(401)
    expect(await firstReplay.json()).toEqual({ error: 'unauthorized' })
    // One past-grace replay is a refusal, and the live token keeps working.
    expect((await sessionGet(signed, '/admin/api/hosts')).status).toBe(200)

    const secondReplay = await request('/admin/api/hosts', { headers: { cookie: oldCookie } })
    expect(secondReplay.status).toBe(401)
    const row = await db.query('SELECT revoked_at FROM console_sessions WHERE account_id = $1', [
      accountA
    ])
    expect(row.rows[0]?.revoked_at).not.toBeNull()
    expect((await request('/admin/api/hosts', { headers: { cookie: signed.cookie } })).status).toBe(
      401
    )
  })

  it('gates deployment-wide data on the configured operator list and fails closed', async () => {
    const operator = await consoleSignIn('a@example.test', SECRET_A)
    expect((await sessionGet(operator, '/admin/api/readiness')).status).toBe(200)

    const other = await consoleSignIn('b@example.test', SECRET_B)
    const denied = await sessionGet(other, '/admin/api/readiness')
    expect(denied.status).toBe(403)
    expect(await denied.json()).toEqual({ error: 'operator_only' })
    // Owner-scoped rows stay available to a non-operator.
    expect((await sessionGet(other, '/admin/api/hosts')).status).toBe(200)

    const saved = app
    app = buildApp(parseConfig({ ...baseEnv, CONSOLE_OPERATOR_ACCOUNT_IDS: '' }))
    try {
      const closed = await consoleSignIn('a@example.test', SECRET_A)
      const refused = await sessionGet(closed, '/admin/api/readiness')
      expect(refused.status).toBe(403)
      expect(await refused.json()).toEqual({ error: 'operator_only' })
    } finally {
      app = saved
    }
  })

  it('does not spend a step-up code on a missing target', async () => {
    const signed = await consoleSignIn('a@example.test', SECRET_A)
    const slug = newArtifactSlug()
    await insertArtifact(accountA, slug, 'real')
    await insertMachine(accountA, 'machine-a')

    const totp = freshTotp(SECRET_A)
    const missing = await action(signed, `/admin/api/artifacts/${newArtifactSlug()}/delete`, { totp })
    expect(missing.status).toBe(404)
    const deleted = await action(signed, `/admin/api/artifacts/${slug}/delete`, { totp })
    expect(deleted.status).toBe(200)

    const second = freshTotp(SECRET_A)
    const missingMachine = await action(signed, '/admin/api/machines/absent/revoke', { totp: second })
    expect(missingMachine.status).toBe(404)
    const revoked = await action(signed, '/admin/api/machines/machine-a/revoke', { totp: second })
    expect(revoked.status).toBe(200)
  })

  it('prunes expired and revoked console sessions and keeps a live one', async () => {
    const signed = await consoleSignIn('a@example.test', SECRET_A)
    const family = await db.query(
      'INSERT INTO session_families (account_id) VALUES ($1) RETURNING id',
      [accountA]
    )
    const familyId = String(family.rows[0]?.id)
    await db.query(
      `INSERT INTO console_sessions (account_id, family_id, token_hash, created_at, expires_at)
       VALUES ($1, $2, $3, now() - interval '13 hours', now() - interval '1 hour')`,
      [accountA, familyId, randomBytes(32)]
    )
    await db.query(
      `INSERT INTO console_sessions (account_id, family_id, token_hash, revoked_at, expires_at)
       VALUES ($1, $2, $3, now(), now() + interval '1 hour')`,
      [accountA, familyId, randomBytes(32)]
    )

    const counts = await runRetention(db)
    expect(counts.consoleSessions).toBe(2)
    const remaining = await db.query('SELECT count(*)::int AS n FROM console_sessions')
    expect(remaining.rows[0]?.n).toBe(1)
    expect((await sessionGet(signed, '/admin/api/hosts')).status).toBe(200)
  })

  it('the documented revocation runs unchanged with two live sessions', async () => {
    await consoleSignIn('a@example.test', SECRET_A)
    await consoleSignIn('a@example.test', SECRET_A)
    expect(
      (
        await db.query(
          'SELECT count(*)::int AS n FROM console_sessions WHERE account_id = $1 AND revoked_at IS NULL',
          [accountA]
        )
      ).rows[0]?.n
    ).toBe(2)

    const doc = await readFile(join(import.meta.dirname, '../../../../docs/deployment.md'), 'utf8')
    const block = /```sh\n([\s\S]*?UPDATE console_sessions[\s\S]*?)```/.exec(doc)?.[1]
    expect(block).toBeTruthy()
    const open = (block as string).indexOf('-c "') + 4
    const sql = (block as string)
      .slice(open, (block as string).lastIndexOf('"'))
      .replaceAll('<account-uuid>', accountA)
    await db.query(sql)

    const sessions = await db.query('SELECT revoked_at FROM console_sessions WHERE account_id = $1', [
      accountA
    ])
    expect(sessions.rows).toHaveLength(2)
    expect(sessions.rows.every((row) => row.revoked_at !== null)).toBe(true)
    expect(
      (await db.query('SELECT count(*)::int AS n FROM session_families WHERE revoked_at IS NULL'))
        .rows[0]?.n
    ).toBe(0)
  })

  it('serves exactly the design CSP with a same-origin stylesheet and no inline style', async () => {
    const signed = await consoleSignIn('a@example.test', SECRET_A)
    const page = await authHost('/admin', { headers: { cookie: signed.cookie } })
    expect(page.status).toBe(404)
    const api = await authHost('/admin/api/hosts', { headers: { cookie: signed.cookie } })
    expect(api.status).toBe(404)

    const shell = await sessionGet(signed, '/admin')
    expect(CONSOLE_CSP).toBe(DESIGN_CSP)
    expect(shell.headers.get('content-security-policy')).toBe(DESIGN_CSP)
    expect(shell.headers.get('x-content-type-options')).toBe('nosniff')
    expect(shell.headers.get('x-frame-options')).toBe('DENY')
    expect(shell.headers.get('cache-control')).toBe('no-store')
    const html = await shell.text()
    expect(html).toMatch(/<link rel="stylesheet" href="\/admin\/assets\/console-[0-9a-f]{12}\.css">/)
    expect(html).toMatch(/<script src="\/admin\/assets\/console-[0-9a-f]{12}\.js" defer><\/script>/)
    expect(html).not.toContain('<style>')
    expect(html).not.toMatch(/<script(?![^>]*src=)/)

    const cssPath = /<link rel="stylesheet" href="([^"]+)">/.exec(html)?.[1] as string
    const jsPath = /<script src="([^"]+)" defer><\/script>/.exec(html)?.[1] as string
    for (const [path, type] of [
      [cssPath, 'text/css'],
      [jsPath, 'text/javascript']
    ] as const) {
      const asset = await request(path)
      expect(asset.status).toBe(200)
      expect(asset.headers.get('content-type')).toContain(type)
      expect(asset.headers.get('content-security-policy')).toBe(DESIGN_CSP)
    }
    expect((await request('/admin/assets/console-deadbeef0000.css')).status).toBe(404)
  })

  const PAGES = [
    '/admin',
    '/admin/hosts',
    '/admin/connectors',
    '/admin/deliveries',
    '/admin/artifacts',
    '/admin/audit'
  ] as const

  it('answers every console page with a session and redirects every page without one', async () => {
    for (const path of PAGES) {
      const anonymous = await request(path)
      expect(anonymous.status, path).toBe(302)
      expect(anonymous.headers.get('location'), path).toBe('/admin/login')
      expect(anonymous.headers.get('cache-control'), path).toBe('no-store')
    }

    const signed = await consoleSignIn('a@example.test', SECRET_A)
    for (const path of PAGES) {
      const page = await sessionGet(signed, path)
      expect(page.status, path).toBe(200)
      expect(page.headers.get('content-security-policy'), path).toBe(DESIGN_CSP)
      expect(page.headers.get('x-frame-options'), path).toBe('DENY')
      const html = await page.text()
      expect(html, path).toContain('<meta name="csrf-token" content="')
      expect(html, path).toMatch(/href="\/admin\/assets\/console-[0-9a-f]{12}\.css"/)
      expect(html, path).toMatch(/src="\/admin\/assets\/console-[0-9a-f]{12}\.js"/)
      expect(html, path).toContain('Skip to content')
      expect(html, path).toContain('aria-current="page"')
    }
  })

  it('shows the readiness panel to an operator only', async () => {
    const operator = await consoleSignIn('a@example.test', SECRET_A)
    const operatorPage = await sessionGet(operator, '/admin')
    const operatorHtml = await operatorPage.text()
    expect(operatorHtml).toContain('Deployment readiness')
    expect(operatorHtml).toContain('data-operator="true"')

    const other = await consoleSignIn('b@example.test', SECRET_B)
    const otherPage = await sessionGet(other, '/admin')
    expect(otherPage.status).toBe(200)
    const otherHtml = await otherPage.text()
    expect(otherHtml).not.toContain('Deployment readiness')
    expect(otherHtml).not.toContain('data-operator="true"')
    expect(otherHtml).toContain('data-operator="false"')
  })

  it('escapes hostile host, bot, rule and artifact text instead of rendering markup', async () => {
    const hostileHost = '<script>alert("host")</script>'
    const hostileBot = '<img src=x onerror=alert("bot")>'
    const hostileRule = '"><script>alert("rule")</script>'
    const hostileTitle = '<img src=x onerror=alert("title")>'
    await insertMachine(accountA, 'machine-a')
    await db.query(
      `INSERT INTO connector_hosts (account_id, machine_id, hello_rev, hello_received_at, hello, last_poll_at)
       VALUES ($1, 'machine-a', 1, now(), $2::jsonb, now())`,
      [
        accountA,
        JSON.stringify({
          hostName: hostileHost,
          platform: 'linux',
          runtime: 'serve',
          orcaVersion: '1.0.0',
          ownerName: 'Owner'
        })
      ]
    )
    await db.query(
      `INSERT INTO host_bots (account_id, machine_id, bot_id, record)
       VALUES ($1, 'machine-a', 'bot-a', $2::jsonb)`,
      [accountA, JSON.stringify({ id: 'bot-a', name: hostileBot, agent: 'claude', paused: false })]
    )
    await db.query(
      `INSERT INTO host_triggers (account_id, machine_id, trigger_id, automation_id, source, event, rule)
       VALUES ($1, 'machine-a', 'trigger-a', 'automation-a', 'github', $2, $3::jsonb)`,
      [accountA, hostileRule, JSON.stringify({ id: 'trigger-a', source: 'github', event: hostileRule })]
    )
    const slug = newArtifactSlug()
    await insertArtifact(accountA, slug, hostileTitle)

    const signed = await consoleSignIn('a@example.test', SECRET_A)
    const hosts = await (await sessionGet(signed, '/admin/hosts')).text()
    expect(hosts).toContain('&lt;script&gt;alert(&quot;host&quot;)&lt;/script&gt;')
    expect(hosts).toContain('&lt;img src=x onerror=alert(&quot;bot&quot;)&gt;')
    expect(hosts).toContain('&quot;&gt;&lt;script&gt;alert(&quot;rule&quot;)&lt;/script&gt;')
    expect(hosts).not.toContain(hostileHost)
    expect(hosts).not.toContain(hostileBot)

    const artifacts = await (await sessionGet(signed, '/admin/artifacts')).text()
    expect(artifacts).toContain('&lt;img src=x onerror=alert(&quot;title&quot;)&gt;')
    expect(artifacts).not.toContain(hostileTitle)
  })

  it('renders step-up dialogs, the CSRF meta and no inline script or style', async () => {
    const slug = newArtifactSlug()
    await insertArtifact(accountA, slug, 'A titled artifact')
    await insertMachine(accountA, 'machine-a')
    const signed = await consoleSignIn('a@example.test', SECRET_A)

    for (const [path, action] of [
      ['/admin/artifacts', `/admin/api/artifacts/${slug}/delete`],
      ['/admin/hosts', '/admin/api/machines/machine-a/revoke']
    ] as const) {
      const html = await (await sessionGet(signed, path)).text()
      expect(html, path).toContain('<dialog')
      expect(html, path).toContain(`action="${action}"`)
      expect(html, path).toContain('name="totp"')
      expect(html, path).toContain('required')
      expect(html, path).toContain('Authenticator code')
      expect(html, path).not.toMatch(/\son[a-z]+=/i)
      expect(html, path).not.toMatch(/\sstyle=/i)
    }

    const shell = await (await sessionGet(signed, '/admin/hosts')).text()
    const scriptPath = /<script src="([^"]+)" defer><\/script>/.exec(shell)?.[1] as string
    const script = await (await request(scriptPath)).text()
    expect(script).toContain("'x-kairo-csrf'")
    expect(script).toContain('step_up_required')
    expect(script).toContain('Try again')
  })
})
