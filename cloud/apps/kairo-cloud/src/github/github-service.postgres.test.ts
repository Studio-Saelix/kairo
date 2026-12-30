import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  CONNECTOR_AUDIENCE,
  CONNECTOR_PURPOSE,
  loadSigningKeys,
  signJwt
} from '../auth/signing-keys.js'
import { parseConfig } from '../config.js'
import { latestVersion, loadMigrations, migrate } from '../db/migrate.js'
import { createDatabase, type Database } from '../db/pool.js'
import { createLogger, type Logger } from '../logger.js'
import { createApp } from '../server.js'
import { createConnectorRoutes } from '../connector/connector-service.js'

const databaseUrl = process.env.TEST_DATABASE_URL
const ISSUER = 'http://127.0.0.1:8080'
const NONCE = 'n'.repeat(43)
const SLUG = 'kairo-connect'
const STATE_KEYS = ['account', 'accounts', 'defaultBotId', 'installUrl', 'installations'].sort()

// The client's connector-bot-github-contract shape, mirrored so the assertion fails if a key moves.
type ClientState = {
  installUrl: string
  account: { userId: string; login: string } | null
  accounts: {
    userId: string
    login: string
    installations: string[]
    defaultBotId: string | null
  }[]
  installations: {
    installationId: string
    accountLogin: string
    repositories: { fullName: string }[] | null
  }[]
  defaultBotId: string | null
}

type RecordedCall = Readonly<{
  method: string
  path: string
  query: string | null
  authorization: string | null
  body: string
}>

class FakeGitHub {
  calls: RecordedCall[] = []
  accessToken = 'ghu_test_access_token_never_logged'
  user: { id: number; login: string; name: string | null; email: string | null } = {
    id: 4242,
    login: 'octocat',
    name: 'Mona Octocat',
    email: 'mona@example.test'
  }
  installations: unknown[] = []
  appBot: { id: number; login: string } = { id: 7001, login: `${SLUG}[bot]` }
  searchItems: { id: number; login: string }[] = []
  baseUrl = ''
  private readonly server: Server

  constructor() {
    this.server = createServer((request, response) => {
      void this.handle(request, response)
    })
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
    const address = this.server.address()
    if (address === null || typeof address === 'string') {
      throw new Error('fake GitHub did not bind')
    }
    this.baseUrl = `http://127.0.0.1:${address.port}`
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve, reject) =>
      this.server.close((error) => (error ? reject(error) : resolve()))
    )
  }

  reset(): void {
    this.calls = []
    this.accessToken = 'ghu_test_access_token_never_logged'
    this.user = {
      id: 4242,
      login: 'octocat',
      name: 'Mona Octocat',
      email: 'mona@example.test'
    }
    this.installations = []
    this.appBot = { id: 7001, login: `${SLUG}[bot]` }
    this.searchItems = []
  }

  exchanges(): number {
    return this.calls.filter((call) => call.path === '/login/oauth/access_token').length
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = []
    for await (const chunk of request) {
      chunks.push(Buffer.from(chunk as Buffer))
    }
    const body = Buffer.concat(chunks).toString('utf8')
    const url = new URL(request.url ?? '/', this.baseUrl || 'http://127.0.0.1')
    this.calls.push({
      method: request.method ?? '',
      path: url.pathname,
      query: url.searchParams.get('q'),
      authorization: request.headers.authorization ?? null,
      body
    })

    const json = (status: number, value: unknown): void => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(value))
    }

    if (request.method === 'POST' && url.pathname === '/login/oauth/access_token') {
      json(200, { access_token: this.accessToken, token_type: 'bearer', scope: '' })
      return
    }
    if (request.method === 'GET' && url.pathname === '/user') {
      json(200, this.user)
      return
    }
    if (request.method === 'GET' && url.pathname === '/user/installations') {
      json(200, { total_count: this.installations.length, installations: this.installations })
      return
    }
    if (request.method === 'GET' && url.pathname === '/users') {
      json(200, { total_count: this.searchItems.length, items: this.searchItems })
      return
    }
    if (request.method === 'GET' && url.pathname.startsWith('/users/')) {
      const name = decodeURIComponent(url.pathname.slice('/users/'.length))
      if (name.endsWith('[bot]')) {
        json(200, this.appBot)
        return
      }
    }
    json(404, { message: 'not found' })
  }
}

const installation = (id: number, login: string, type = 'User') => ({
  id,
  account: { login, type },
  repository_selection: 'all'
})

describe.skipIf(!databaseUrl)('GitHub connect and link state against PostgreSQL', () => {
  const schema = `kairo_github_test_${randomBytes(6).toString('hex')}`
  const logLines: string[] = []
  const logger: Logger = createLogger('debug', (line) => logLines.push(line))
  const fake = new FakeGitHub()
  let admin: Database
  let db: Database
  let app: ReturnType<typeof createApp>
  let accountA: string
  let accountB: string
  let keys: ReturnType<typeof loadSigningKeys>
  let tokenA: string
  let tokenA2: string
  let tokenB: string

  const request = (
    path: string,
    options: { method?: string; token?: string; body?: unknown; cookie?: string } = {}
  ): Promise<Response> =>
    Promise.resolve(
      app.request(path, {
        method: options.method ?? 'GET',
        headers: {
          ...(options.token === undefined ? {} : { authorization: `Bearer ${options.token}` }),
          ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(options.cookie === undefined ? {} : { cookie: options.cookie })
        },
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) })
      })
    )

  const stateOf = async (token: string): Promise<ClientState> => {
    const response = await request('/v1/connector/github/state', { token })
    expect(response.status).toBe(200)
    const body = (await response.json()) as ClientState
    expect(Object.keys(body).sort()).toEqual(STATE_KEYS)
    return body
  }

  const connectTrip = async (
    token: string,
    options: { addAccess?: { workspace?: string }; loopbackPort?: number | null } = {}
  ): Promise<{ tripId: string; authorizeUrl: string }> => {
    const loopbackPort = options.loopbackPort === undefined ? 53_000 : options.loopbackPort
    const response = await request('/v1/connector/github/connect', {
      method: 'POST',
      token,
      body: {
        v: 1,
        ...(loopbackPort === null ? {} : { loopbackPort, loopbackNonce: NONCE }),
        ...(options.addAccess === undefined ? {} : { addAccess: options.addAccess })
      }
    })
    expect(response.status).toBe(200)
    const body = (await response.json()) as { authorizeUrl: string }
    const tripId = new URL(body.authorizeUrl).searchParams.get('trip')
    expect(tripId).toBeTruthy()
    return { tripId: tripId as string, authorizeUrl: body.authorizeUrl }
  }

  const openStart = async (
    tripId: string
  ): Promise<{ state: string; cookie: string; location: string }> => {
    const response = await request(`/oauth/github/start?trip=${encodeURIComponent(tripId)}`)
    expect(response.status).toBe(302)
    const location = response.headers.get('location')
    expect(location).toBeTruthy()
    const state = new URL(location as string).searchParams.get('state')
    expect(state).toBeTruthy()
    const setCookie = response.headers.get('set-cookie')
    expect(setCookie).toBeTruthy()
    return {
      state: state as string,
      cookie: (setCookie as string).split(';')[0] as string,
      location: location as string
    }
  }

  const verifyCallback = async (
    state: string,
    options: { cookie?: string; extra?: string; code?: string } = {}
  ): Promise<Response> =>
    request(
      `/oauth/github/callback?code=${options.code ?? 'fake-code'}&state=${encodeURIComponent(state)}${
        options.extra ?? ''
      }`,
      options.cookie === undefined ? {} : { cookie: options.cookie }
    )

  const redeem = (token: string, result: string): Promise<Response> =>
    request('/v1/connector/github/connect/redeem', {
      method: 'POST',
      token,
      body: { v: 1, result }
    })

  const finish = async (
    token: string
  ): Promise<{ result: string; callback: Response; redeemed: Response }> => {
    const { tripId } = await connectTrip(token)
    const { state, cookie } = await openStart(tripId)
    const callback = await verifyCallback(state, { cookie })
    expect(callback.status).toBe(302)
    const location = new URL(callback.headers.get('location') as string)
    const result = location.searchParams.get('r')
    expect(result).toBeTruthy()
    const redeemed = await redeem(token, result as string)
    return { result: result as string, callback, redeemed }
  }

  beforeAll(async () => {
    await fake.start()
    const url = new URL(databaseUrl as string)
    admin = createDatabase(url.href, logger)
    await admin.query(`CREATE SCHEMA ${schema}`)
    url.searchParams.set('options', `-c search_path=${schema},public`)
    db = createDatabase(url.href, logger)
    await migrate(db, loadMigrations())

    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const material = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
    keys = loadSigningKeys({ kid: 'test-1', material }, undefined)
    const config = parseConfig({
      PUBLIC_BASE_URL: ISSUER,
      DATABASE_URL: databaseUrl as string,
      SESSION_SIGNING_KEY: material,
      SESSION_SIGNING_KEY_ID: 'test-1',
      TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
      GITHUB_APP_ID: '123456',
      GITHUB_APP_SLUG: SLUG,
      GITHUB_CLIENT_ID: 'client-id',
      GITHUB_CLIENT_SECRET: 'client-secret',
      GITHUB_API_BASE_URL: fake.baseUrl,
      GITHUB_OAUTH_BASE_URL: fake.baseUrl
    })

    app = createApp({
      version: 'test',
      db,
      expectedMigration: latestVersion(loadMigrations()),
      logger,
      connector: createConnectorRoutes({
        db,
        logger,
        keys,
        issuer: ISSUER,
        pollHoldMs: 0,
        recheckMs: 10,
        github: { config: config.github, publicBaseUrl: config.publicBaseUrl }
      })
    })

    const sign = async (accountId: string, machineId: string): Promise<string> =>
      (
        await signJwt(keys, {
          audience: CONNECTOR_AUDIENCE,
          purpose: CONNECTOR_PURPOSE,
          subject: accountId,
          issuer: ISSUER,
          expiresInSeconds: 300,
          extraClaims: { mid: machineId }
        })
      ).token

    const accounts = await db.query(
      `INSERT INTO accounts (email, password_hash, totp_secret)
       VALUES ('gh-a@example.test', 'x', '\\x00'), ('gh-b@example.test', 'x', '\\x00')
       RETURNING id, email`
    )
    accountA = String(accounts.rows.find((row) => row.email === 'gh-a@example.test')?.id)
    accountB = String(accounts.rows.find((row) => row.email === 'gh-b@example.test')?.id)
    await db.query(
      `INSERT INTO machines (account_id, machine_id)
       VALUES ($1, 'm-a'), ($1, 'm-a2'), ($2, 'm-b')`,
      [accountA, accountB]
    )
    tokenA = await sign(accountA, 'm-a')
    tokenA2 = await sign(accountA, 'm-a2')
    tokenB = await sign(accountB, 'm-b')
  }, 60_000)

  afterAll(async () => {
    await fake.close()
    await db?.close()
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await admin?.close()
  })

  beforeEach(async () => {
    fake.reset()
    logLines.length = 0
    await db.query(
      `TRUNCATE github_pending_links, github_installations, github_links, github_app_settings,
                audit_events, deliveries, host_triggers, host_bots, connector_hosts,
                host_key_nonces, host_keys, refresh_tokens, session_families, sessions,
                auth_codes, machines, accounts RESTART IDENTITY CASCADE`
    )
    const accounts = await db.query(
      `INSERT INTO accounts (email, password_hash, totp_secret)
       VALUES ('gh-a@example.test', 'x', '\\x00'), ('gh-b@example.test', 'x', '\\x00')
       RETURNING id, email`
    )
    accountA = String(accounts.rows.find((row) => row.email === 'gh-a@example.test')?.id)
    accountB = String(accounts.rows.find((row) => row.email === 'gh-b@example.test')?.id)
    await db.query(
      `INSERT INTO machines (account_id, machine_id)
       VALUES ($1, 'm-a'), ($1, 'm-a2'), ($2, 'm-b')`,
      [accountA, accountB]
    )
    const sign = async (accountId: string, machineId: string): Promise<string> =>
      (
        await signJwt(keys, {
          audience: CONNECTOR_AUDIENCE,
          purpose: CONNECTOR_PURPOSE,
          subject: accountId,
          issuer: ISSUER,
          expiresInSeconds: 300,
          extraClaims: { mid: machineId }
        })
      ).token
    tokenA = await sign(accountA, 'm-a')
    tokenA2 = await sign(accountA, 'm-a2')
    tokenB = await sign(accountB, 'm-b')
  })

  it('runs start → callback → redeem and answers the client state shape', async () => {
    fake.installations = [installation(9001, 'octocat')]
    const { tripId } = await connectTrip(tokenA, { addAccess: { workspace: 'octocat' } })
    const started = await openStart(tripId)
    const authorize = new URL(started.location)
    expect(authorize.origin).toBe(fake.baseUrl)
    expect(authorize.pathname).toBe('/login/oauth/authorize')
    expect(authorize.searchParams.get('client_id')).toBe('client-id')
    expect(authorize.searchParams.get('redirect_uri')).toBe(`${ISSUER}/oauth/github/callback`)
    expect(authorize.searchParams.get('prompt')).toBe('select_account')
    expect(started.cookie.startsWith('__Host-kairo_github_state=')).toBe(true)

    const callback = await verifyCallback(started.state, { cookie: started.cookie })
    expect(callback.status).toBe(302)
    const loopback = new URL(callback.headers.get('location') as string)
    expect(loopback.origin).toBe('http://127.0.0.1:53000')
    expect(loopback.pathname).toBe('/connector/done')
    expect(loopback.searchParams.get('n')).toBe(NONCE)
    const result = loopback.searchParams.get('r')
    expect(result).toMatch(/^[A-Za-z0-9_-]{43}$/)

    const redeemed = await redeem(tokenA, result as string)
    expect(redeemed.status).toBe(200)
    expect(await redeemed.json()).toEqual({
      identity: {
        userId: '4242',
        name: 'Mona Octocat',
        handle: 'octocat',
        email: 'mona@example.test'
      },
      install: 'installed'
    })

    const link = await db.query(
      'SELECT login, email, default_bot_id FROM github_links WHERE account_id = $1',
      [accountA]
    )
    expect(link.rows[0]).toMatchObject({ login: 'octocat', default_bot_id: null })
    expect(link.rows).toHaveLength(1)

    const state = await stateOf(tokenA)
    expect(state.installUrl).toBe(`${fake.baseUrl}/apps/${SLUG}/installations/new`)
    expect(state.account).toEqual({ userId: '4242', login: 'octocat' })
    expect(state.accounts).toEqual([
      { userId: '4242', login: 'octocat', installations: ['9001'], defaultBotId: null }
    ])
    expect(state.installations).toEqual([
      { installationId: '9001', accountLogin: 'octocat', repositories: null }
    ])
    expect(state.defaultBotId).toBeNull()

    expect(fake.calls.some((call) => decodeURIComponent(call.path).includes(`${SLUG}[bot]`))).toBe(
      true
    )
    const settings = await db.query('SELECT app_bot_user_id FROM github_app_settings')
    expect(String(settings.rows[0]?.app_bot_user_id)).toBe('7001')
    expect(logLines.join('\n')).not.toContain(fake.accessToken)
  })

  it('refuses a callback whose state does not match, before any exchange', async () => {
    const { tripId } = await connectTrip(tokenA)
    const { state, cookie } = await openStart(tripId)
    const response = await verifyCallback(`${state}x`, { cookie })
    expect(response.status).toBe(400)
    expect(response.headers.get('location')).toBeNull()
    expect(fake.exchanges()).toBe(0)
    const row = await db.query(
      'SELECT state_hash, code_hash, consumed_at FROM github_pending_links WHERE trip_id = $1',
      [tripId]
    )
    expect(row.rows[0]?.state_hash).not.toBeNull()
    expect(row.rows[0]?.code_hash).toBeNull()
    expect(row.rows[0]?.consumed_at).toBeNull()
  })

  it('refuses a callback without the state cookie and changes nothing', async () => {
    const { tripId } = await connectTrip(tokenA)
    const { state } = await openStart(tripId)
    const response = await verifyCallback(state)
    expect(response.status).toBe(400)
    expect(response.headers.get('location')).toBeNull()
    expect(fake.exchanges()).toBe(0)
    const row = await db.query(
      'SELECT state_hash, code_hash FROM github_pending_links WHERE trip_id = $1',
      [tripId]
    )
    expect(row.rows[0]?.state_hash).not.toBeNull()
    expect(row.rows[0]?.code_hash).toBeNull()
  })

  it('refuses a replayed trip after a successful callback', async () => {
    const { tripId } = await connectTrip(tokenA)
    const { state, cookie } = await openStart(tripId)
    expect((await verifyCallback(state, { cookie })).status).toBe(302)
    const replay = await verifyCallback(state, { cookie })
    expect(replay.status).toBe(400)
    expect(replay.headers.get('location')).toBeNull()
    expect(fake.exchanges()).toBe(1)
    const row = await db.query(
      'SELECT code_hash, state_hash FROM github_pending_links WHERE trip_id = $1',
      [tripId]
    )
    expect(row.rows[0]?.code_hash).not.toBeNull()
    expect(row.rows[0]?.state_hash).toBeNull()
  })

  it('refuses an expired trip at start and at callback', async () => {
    const first = await connectTrip(tokenA)
    await db.query(
      `UPDATE github_pending_links
          SET created_at = now() - interval '20 minutes', expires_at = now() - interval '1 minute'
        WHERE trip_id = $1`,
      [first.tripId]
    )
    const start = await request(`/oauth/github/start?trip=${encodeURIComponent(first.tripId)}`)
    expect(start.status).toBe(400)
    expect(start.headers.get('location')).toBeNull()

    const second = await connectTrip(tokenA)
    const { state, cookie } = await openStart(second.tripId)
    await db.query(
      `UPDATE github_pending_links
          SET created_at = now() - interval '20 minutes', expires_at = now() - interval '1 minute'
        WHERE trip_id = $1`,
      [second.tripId]
    )
    const callback = await verifyCallback(state, { cookie })
    expect(callback.status).toBe(400)
    expect(callback.headers.get('location')).toBeNull()
    expect(fake.exchanges()).toBe(0)
  })

  it('lets a result be redeemed once only', async () => {
    const { result } = await finish(tokenA)
    const second = await redeem(tokenA, result)
    expect(second.status).toBe(409)
    expect(await second.json()).toEqual({ error: 'expired' })
  })

  it('refuses a redeem by another account or another machine', async () => {
    const { tripId } = await connectTrip(tokenA)
    const { state, cookie } = await openStart(tripId)
    const callback = await verifyCallback(state, { cookie })
    const result = new URL(callback.headers.get('location') as string).searchParams.get(
      'r'
    ) as string

    const otherAccount = await redeem(tokenB, result)
    expect(otherAccount.status).toBe(409)
    expect(await otherAccount.json()).toEqual({ error: 'wrong_account' })

    const otherMachine = await redeem(tokenA2, result)
    expect(otherMachine.status).toBe(409)
    expect(await otherMachine.json()).toEqual({ error: 'wrong_account' })

    expect((await redeem(tokenA, result)).status).toBe(200)
  })

  it('binds installations to the trip and ignores query-string installation ids', async () => {
    fake.installations = [installation(9001, 'octocat')]
    const { tripId } = await connectTrip(tokenA)
    const { state, cookie } = await openStart(tripId)
    const callback = await verifyCallback(state, {
      cookie,
      extra: '&installation_id=777&setup_action=install'
    })
    const result = new URL(callback.headers.get('location') as string).searchParams.get(
      'r'
    ) as string
    expect((await redeem(tokenA, result)).status).toBe(200)

    const rows = await db.query(
      'SELECT installation_id FROM github_installations WHERE account_id = $1',
      [accountA]
    )
    expect(rows.rows.map((row) => String(row.installation_id))).toEqual(['9001'])
    const parsed = await stateOf(tokenA)
    expect(parsed.installations.map((entry) => entry.installationId)).toEqual(['9001'])
  })

  it('decides the install enum from the installation list and addAccess', async () => {
    const installFor = async (options: {
      installations: unknown[]
      addAccess?: { workspace?: string }
    }): Promise<string> => {
      fake.installations = options.installations
      const { tripId } = await connectTrip(
        tokenA,
        options.addAccess === undefined ? {} : { addAccess: options.addAccess }
      )
      const { state, cookie } = await openStart(tripId)
      const callback = await verifyCallback(state, { cookie })
      const result = new URL(callback.headers.get('location') as string).searchParams.get(
        'r'
      ) as string
      const redeemed = await redeem(tokenA, result)
      expect(redeemed.status).toBe(200)
      return ((await redeemed.json()) as { install: string }).install
    }

    expect(
      await installFor({
        installations: [installation(9001, 'octocat')],
        addAccess: { workspace: 'octocat' }
      })
    ).toBe('installed')
    expect(await installFor({ installations: [], addAccess: {} })).toBe('requested')
    expect(await installFor({ installations: [], addAccess: { workspace: 'acme-org' } })).toBe(
      'needs_admin'
    )
    expect(await installFor({ installations: [] })).toBe('none')
  })

  it('unlinks the oldest link by default and keeps the App installed', async () => {
    fake.installations = [installation(9001, 'first-user')]
    fake.user = { id: 111, login: 'first-user', name: 'First', email: null }
    expect((await finish(tokenA)).redeemed.status).toBe(200)

    fake.installations = [installation(9002, 'second-user', 'Organization')]
    fake.user = { id: 222, login: 'second-user', name: 'Second', email: null }
    expect((await finish(tokenA)).redeemed.status).toBe(200)

    await db.query(
      "UPDATE github_links SET linked_at = now() - interval '10 minutes' WHERE github_user_id = 111"
    )
    await db.query(
      "UPDATE github_links SET linked_at = now() - interval '5 minutes' WHERE github_user_id = 222"
    )

    const before = await stateOf(tokenA)
    expect(before.account?.login).toBe('first-user')
    expect(before.accounts.map((entry) => entry.login)).toEqual(['first-user', 'second-user'])
    expect(before.installations.map((entry) => entry.installationId)).toEqual(['9001', '9002'])

    expect(
      (await request('/v1/connector/github/link', { method: 'DELETE', token: tokenA })).status
    ).toBe(204)
    const afterOldest = await stateOf(tokenA)
    expect(afterOldest.account?.login).toBe('second-user')
    expect(afterOldest.accounts.map((entry) => entry.login)).toEqual(['second-user'])
    expect(afterOldest.installations.map((entry) => entry.installationId)).toEqual(['9002'])

    expect(
      (
        await request('/v1/connector/github/link?userId=222', {
          method: 'DELETE',
          token: tokenA
        })
      ).status
    ).toBe(204)
    const afterBoth = await stateOf(tokenA)
    expect(afterBoth.account).toBeNull()
    expect(afterBoth.accounts).toEqual([])
    expect(afterBoth.installations).toEqual([])
  })

  it('rejects a malformed users query without calling GitHub', async () => {
    const malformed = await request('/v1/connector/github/users?q=bad!name', { token: tokenA })
    expect(malformed.status).toBe(400)
    expect(await malformed.json()).toEqual({ error: 'invalid_request' })
    expect(fake.calls.some((call) => call.path === '/users')).toBe(false)

    fake.searchItems = [
      { id: 4242, login: 'octocat' },
      { id: 9999, login: 'octocat-2' }
    ]
    const found = await request('/v1/connector/github/users?q=octocat', { token: tokenA })
    expect(found.status).toBe(200)
    expect(await found.json()).toEqual({
      members: [{ id: '4242', name: 'octocat' }],
      complete: true
    })
  })

  it('stores and logs no GitHub token', async () => {
    fake.installations = [installation(9001, 'octocat')]
    const { result } = await finish(tokenA)

    const columns = await db.query(
      `SELECT table_name, column_name
         FROM information_schema.columns
        WHERE table_schema = $1 AND table_name LIKE 'github_%'`,
      [schema]
    )
    expect(columns.rows.some((row) => /token/i.test(String(row.column_name)))).toBe(false)

    const rows = await Promise.all(
      ['github_pending_links', 'github_links', 'github_installations'].map((table) =>
        db.query(`SELECT * FROM ${table}`)
      )
    )
    const stored = JSON.stringify(rows.map((row) => row.rows))
    expect(stored).not.toContain(fake.accessToken)
    expect(logLines.join('\n')).not.toContain(fake.accessToken)
    expect(logLines.join('\n')).not.toContain('client-secret')
    expect(result).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })

  it('sets and clears a per-link default bot', async () => {
    fake.installations = [installation(9001, 'octocat')]
    expect((await finish(tokenA)).redeemed.status).toBe(200)
    const set = await request('/v1/connector/github/default-bot', {
      method: 'PUT',
      token: tokenA,
      body: { v: 1, botId: 'bot-1' }
    })
    expect(set.status).toBe(204)
    const state = await stateOf(tokenA)
    expect(state.defaultBotId).toBe('bot-1')
    expect(state.accounts[0]?.defaultBotId).toBe('bot-1')

    const cleared = await request('/v1/connector/github/default-bot', {
      method: 'PUT',
      token: tokenA,
      body: { v: 1, botId: null }
    })
    expect(cleared.status).toBe(204)
  })

  it('answers the deferred shape for an account with no links', async () => {
    const state = await stateOf(tokenB)
    expect(state).toMatchObject({
      account: null,
      accounts: [],
      installations: [],
      defaultBotId: null
    })
    expect(state.installUrl).toBe(`${fake.baseUrl}/apps/${SLUG}/installations/new`)
  })

  it('keeps trips isolated to the account and machine that started them', async () => {
    const { tripId } = await connectTrip(tokenB)
    const row = await db.query(
      'SELECT account_id, machine_id FROM github_pending_links WHERE trip_id = $1',
      [tripId]
    )
    expect(String(row.rows[0]?.account_id)).toBe(accountB)
    expect(row.rows[0]?.machine_id).toBe('m-b')
  })
})
