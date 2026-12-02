import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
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
import { totpAt } from '../auth/totp.js'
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
import { CONSOLE_CSP } from './console-page.js'
import { createConsoleRoutes } from './console-service.js'

const databaseUrl = process.env.TEST_DATABASE_URL
const ISSUER = 'http://127.0.0.1:8080'
const ARTIFACTS = 'http://127.0.0.1:8081'
const PASSWORD = 'correct horse battery staple'
const SECRET_A = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP'
const SECRET_B = 'KRSXG5A2EHPK3PXPJBSWY3DPEHPK3PXP'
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

  async function seedAccount(email: string, secret: string): Promise<string> {
    const inserted = await db.query(
      `INSERT INTO accounts (email, display_name, password_hash, totp_secret)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [email, email.split('@')[0], passwordHash, sealSecret(encryptionKey, secret)]
    )
    return String(inserted.rows[0]?.id)
  }

  function freshTotp(secret: string): string {
    clock += 30_000
    return totpAt(secret, clock) as string
  }

  async function consoleSignIn(email: string, secret: string): Promise<{
    cookie: string
    csrf: string
    callback: Response
  }> {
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
    const callback = await request(callbackUrl.pathname + callbackUrl.search, {
      headers: { cookie: loginCookie }
    })
    expect(callback.status).toBe(303)
    const cookie = cookieHeader(callback)
    const shell = await request('/admin', { headers: { cookie } })
    expect(shell.status).toBe(200)
    const token = /<meta name="csrf-token" content="([^"]*)">/.exec(await shell.text())?.[1]
    expect(token).toBeTruthy()
    return { cookie, csrf: token as string, callback }
  }

  function action(
    path: string,
    cookie: string,
    csrf: string,
    options: { totp?: string; origin?: string | null; token?: string | null } = {}
  ): Promise<Response> {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      cookie
    }
    if (options.origin !== null) headers.origin = options.origin ?? ISSUER
    if (options.token !== null) headers['x-kairo-csrf'] = options.token ?? csrf
    return request(path, {
      method: 'POST',
      headers,
      body: JSON.stringify(options.totp === undefined ? {} : { totp: options.totp })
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
    config = parseConfig({
      PUBLIC_BASE_URL: ISSUER,
      KAIRO_ARTIFACTS_PUBLIC_URL: ARTIFACTS,
      DATABASE_URL: databaseUrl as string,
      SESSION_SIGNING_KEY: material,
      SESSION_SIGNING_KEY_ID: 'test-1',
      TOKEN_ENCRYPTION_KEY: encryptionKeyBase64,
      AUTH_ALLOWED_CLIENT_IDS: 'orca-desktop,kairo-console'
    })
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
    accountA = await seedAccount('a@example.test', SECRET_A)
    accountB = await seedAccount('b@example.test', SECRET_B)
    const logger = createLogger('error', () => {})
    app = createApp({
      version: 'test',
      db,
      expectedMigration,
      logger,
      identity: createIdentityRoutes({ db, logger, config, keys, encryptionKey, now: () => clock }),
      console: createConsoleRoutes({
        db,
        logger,
        config,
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

    const shell = await request('/admin', { headers: { cookie: signed.cookie } })
    expect(shell.status).toBe(200)
    expect(shell.headers.get('content-security-policy')).toBe(CONSOLE_CSP)
    expect(shell.headers.get('cache-control')).toBe('no-store')
    expect(shell.headers.get('referrer-policy')).toBe('no-referrer')
    const shellHtml = await shell.text()
    expect(shellHtml).toContain('a@example.test')
    expect(shellHtml).toMatch(/meta name="csrf-token" content="[^"]+"/)

    const hosts = await request('/admin/api/hosts', { headers: { cookie: signed.cookie } })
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
    const out = await action('/admin/sign-out', signed.cookie, signed.csrf)
    expect(out.status).toBe(204)
    expect((await request('/admin', { headers: { cookie: signed.cookie } })).status).toBe(302)
    expect(
      (await request('/admin/api/hosts', { headers: { cookie: signed.cookie } })).status
    ).toBe(401)

    signed = await consoleSignIn('a@example.test', SECRET_A)
    await db.query('UPDATE session_families SET revoked_at = now()')
    expect((await request('/admin', { headers: { cookie: signed.cookie } })).status).toBe(302)
    expect(
      (await request('/admin/api/hosts', { headers: { cookie: signed.cookie } })).status
    ).toBe(401)

    signed = await consoleSignIn('a@example.test', SECRET_A)
    await db.query('UPDATE accounts SET disabled_at = now() WHERE id = $1', [accountA])
    expect((await request('/admin', { headers: { cookie: signed.cookie } })).status).toBe(302)
    expect(
      (await request('/admin/api/hosts', { headers: { cookie: signed.cookie } })).status
    ).toBe(401)
  })

  it('rejects a missing CSRF token or a foreign Origin without running the action', async () => {
    const signed = await consoleSignIn('a@example.test', SECRET_A)
    const slug = newArtifactSlug()
    await insertArtifact(accountA, slug, 'keep me')
    const totp = freshTotp(SECRET_A)

    const noToken = await action(`/admin/api/artifacts/${slug}/delete`, signed.cookie, signed.csrf, {
      totp,
      token: null
    })
    expect(noToken.status).toBe(403)
    expect(await noToken.json()).toEqual({ error: 'csrf' })

    const noOrigin = await action(`/admin/api/artifacts/${slug}/delete`, signed.cookie, signed.csrf, {
      totp,
      origin: null
    })
    expect(noOrigin.status).toBe(403)

    const foreign = await action(`/admin/api/artifacts/${slug}/delete`, signed.cookie, signed.csrf, {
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

    const noTotp = await action(`/admin/api/artifacts/${slug}/delete`, signed.cookie, signed.csrf)
    expect(noTotp.status).toBe(403)
    expect(await noTotp.json()).toEqual({ error: 'step_up_required' })

    const stale = totpAt(SECRET_A, clock - 10 * 60_000) as string
    const staleDelete = await action(
      `/admin/api/artifacts/${slug}/delete`,
      signed.cookie,
      signed.csrf,
      { totp: stale }
    )
    expect(staleDelete.status).toBe(403)
    expect(await staleDelete.json()).toEqual({ error: 'step_up_invalid' })

    const staleRevoke = await action(
      '/admin/api/machines/machine-a/revoke',
      signed.cookie,
      signed.csrf,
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
      `/admin/api/artifacts/${slug}/delete`,
      signed.cookie,
      signed.csrf,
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
      `/admin/api/artifacts/${slug}/delete`,
      signed.cookie,
      signed.csrf,
      { totp: freshTotp(SECRET_A) }
    )
    expect(second.status).toBe(404)
    expect(await second.json()).toEqual({ error: 'artifact_not_found' })

    await insertMachine(accountA, 'machine-b')
    const totp = freshTotp(SECRET_A)
    const revoked = await action(
      '/admin/api/machines/machine-a/revoke',
      signed.cookie,
      signed.csrf,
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
      '/admin/api/machines/machine-b/revoke',
      signed.cookie,
      signed.csrf,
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
      '/admin/api/machines/machine-a/revoke',
      signed.cookie,
      signed.csrf,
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
      const response = await request(path, { headers: { cookie: signed.cookie } })
      expect(response.status, path).toBe(200)
      const text = await response.text()
      for (const marker of foreignMarkers) expect(text, `${path} leaked ${marker}`).not.toContain(marker)
      // Member lists and delivery payloads are never part of any response.
      expect(text, path).not.toContain('member-a-secret')
      expect(text, path).not.toContain('alpha-delivery-payload')
    }

    expect(await (await request('/admin/api/hosts', { headers: { cookie: signed.cookie } })).text()).toContain('machine-a')
    expect(await (await request('/admin/api/bots', { headers: { cookie: signed.cookie } })).text()).toContain('alpha-bot')
    expect(await (await request('/admin/api/github', { headers: { cookie: signed.cookie } })).text()).toContain('github-a')
    expect(await (await request('/admin/api/deliveries', { headers: { cookie: signed.cookie } })).text()).toContain('alpha_delivery_kind')
    expect(await (await request('/admin/api/audit', { headers: { cookie: signed.cookie } })).text()).toContain('alpha_audit')
  })

  it('audits both actions by kind without payloads', async () => {
    const signed = await consoleSignIn('a@example.test', SECRET_A)
    const slug = newArtifactSlug()
    await insertArtifact(accountA, slug, 'audited')
    await insertMachine(accountA, 'machine-a')

    expect(
      (await action(`/admin/api/artifacts/${slug}/delete`, signed.cookie, signed.csrf, { totp: freshTotp(SECRET_A) })).status
    ).toBe(200)
    expect(
      (await action('/admin/api/machines/machine-a/revoke', signed.cookie, signed.csrf, { totp: freshTotp(SECRET_A) })).status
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

  it('never serves the console from the artifacts host and sends a strict CSP', async () => {
    const signed = await consoleSignIn('a@example.test', SECRET_A)
    const page = await authHost('/admin', { headers: { cookie: signed.cookie } })
    expect(page.status).toBe(404)
    const api = await authHost('/admin/api/hosts', { headers: { cookie: signed.cookie } })
    expect(api.status).toBe(404)

    const shell = await request('/admin', { headers: { cookie: signed.cookie } })
    expect(shell.headers.get('content-security-policy')).toBe(CONSOLE_CSP)
    expect(shell.headers.get('x-content-type-options')).toBe('nosniff')
    expect(shell.headers.get('x-frame-options')).toBe('DENY')
    expect(shell.headers.get('cache-control')).toBe('no-store')
  })
})
