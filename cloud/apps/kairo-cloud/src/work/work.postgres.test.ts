import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  CONNECTOR_AUDIENCE,
  CONNECTOR_PURPOSE,
  loadSigningKeys,
  signJwt
} from '../auth/signing-keys.js'
import { createDeliveryNotifier, type DeliveryNotifier } from '../connector/connector-notifier.js'
import { createConnectorRoutes } from '../connector/connector-service.js'
import { consoleLiveStream } from '../console/console-live.js'
import { revokeMachine } from '../console/console-store.js'
import { loadMigrations, migrate } from '../db/migrate.js'
import { createDatabase, type Database } from '../db/pool.js'
import { createTeamFor } from '../teams/team-store.js'
import { createLogger } from '../logger.js'
import { runRetention } from '../maintenance/retention.js'
import { listReportingHosts, listWork } from './work-store.js'

const databaseUrl = process.env.TEST_DATABASE_URL
const ISSUER = 'http://127.0.0.1:8080'
const DAY_MS = 24 * 60 * 60 * 1000
const silent = createLogger('error', () => {})

function item(id: string, overrides: Record<string, unknown> = {}) {
  return {
    kind: 'item',
    id,
    cause: { kind: 'bot', id: 'b-1', name: 'Feature Agent' },
    title: `Work ${id}`,
    state: 'working',
    botId: 'b-1',
    createdAt: 1,
    changedAt: 1,
    ...overrides
  }
}

const question = {
  text: 'Which guide should name the plan?',
  parts: [{ prompt: 'Pick a name', options: ['Starter guide', 'First steps'] }]
}

describe.skipIf(!databaseUrl)('host work against PostgreSQL', () => {
  const schema = `kairo_work_test_${randomBytes(6).toString('hex')}`
  const key = randomBytes(32)
  let admin: Database
  let db: Database
  let notifier: DeliveryNotifier
  let routes: Hono
  let account: string
  let token: string
  let keys: ReturnType<typeof loadSigningKeys>

  const seedAccount = async (): Promise<string> => {
    const inserted = await db.query(
      `INSERT INTO accounts (email, password_hash, totp_secret) VALUES ($1, 'x', 'x') RETURNING id`,
      [`${randomUUID()}@example.test`]
    )
    const id = String(inserted.rows[0]?.id)
    await createTeamFor(db, { accountId: id, name: null, fallbackName: 'Team' })
    return id
  }

  const report = (body: Record<string, unknown>, bearer = token): Promise<Response> =>
    Promise.resolve(
      routes.request('/v1/connector/work', {
        method: 'PUT',
        headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
        body: JSON.stringify({ v: 1, removed: [], records: [], leftOut: 0, ...body })
      })
    )

  const shown = async (accountId = account): Promise<string[]> =>
    (await listWork(db, key, accountId)).map(({ id }) => id).sort()

  beforeAll(async () => {
    const url = new URL(databaseUrl as string)
    admin = createDatabase(url.href, silent)
    await admin.query(`CREATE SCHEMA ${schema}`)
    url.searchParams.set('options', `-c search_path=${schema},public`)
    db = createDatabase(url.href, silent)
    await migrate(db, loadMigrations())
    notifier = createDeliveryNotifier(url.href, silent)
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const material = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
    keys = loadSigningKeys({ kid: 'test-1', material }, undefined)
    routes = createConnectorRoutes({ db, logger: silent, keys, issuer: ISSUER, encryptionKey: key })
  }, 60_000)

  afterAll(async () => {
    await notifier?.close()
    await db?.close()
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await admin?.close()
  })

  beforeEach(async () => {
    account = await seedAccount()
    await db.query(`INSERT INTO machines (account_id, machine_id) VALUES ($1, 'm-1')`, [account])
    const signed = await signJwt(keys, {
      audience: CONNECTOR_AUDIENCE,
      purpose: CONNECTOR_PURPOSE,
      subject: account,
      issuer: ISSUER,
      expiresInSeconds: 300,
      extraClaims: { mid: 'm-1' }
    })
    token = signed.token
  })

  it('catches up without losing or doubling work after a missed report', async () => {
    const epoch = randomUUID()
    expect((await report({ epoch, seq: 0, records: [item('a'), item('b')] })).status).toBe(204)
    const delta = { epoch, seq: 1, records: [item('a', { state: 'done' })], removed: ['b'] }
    expect((await report(delta)).status).toBe(204)
    expect(await shown()).toEqual(['a'])

    expect((await report(delta)).status).toBe(409)
    expect((await report({ epoch, seq: 3, records: [item('d')] })).status).toBe(409)
    expect((await report({ epoch: randomUUID(), seq: 1 })).status).toBe(409)
    expect(await shown()).toEqual(['a'])

    const whole = { epoch: randomUUID(), seq: 0, records: [item('a'), item('c')] }
    expect((await report(whole)).status).toBe(204)
    expect(await shown()).toEqual(['a', 'c'])
  })

  it('keeps a question unreadable in the database and away from other accounts', async () => {
    await report({
      epoch: randomUUID(),
      seq: 0,
      records: [item('a', { state: 'needs_you', question })]
    })
    const stored = await db.query('SELECT host_work::text AS row FROM host_work')
    expect(String(stored.rows[0]?.row)).not.toContain('guide')
    expect(await listWork(db, key, account)).toMatchObject([{ id: 'a', question }])
    expect(await listWork(db, randomBytes(32), account)).toMatchObject([
      { id: 'a', question: null }
    ])
    const other = await seedAccount()
    expect(await shown(other)).toEqual([])
    expect(await listReportingHosts(db, other)).toEqual([])
  })

  it('shows what a host read about pull requests and issues, and takes a host that sends neither', async () => {
    const read = {
      pullRequests: [
        {
          ref: 'studio/app#812',
          url: 'https://github.com/studio/app/pull/812',
          state: 'open',
          title: 'Sign in with a passkey',
          checks: 'failure',
          review: 'changes_requested',
          conflicts: false,
          readAt: 5
        }
      ],
      issue: { key: 'KAI-42', state: { name: 'In Progress', type: 'started' }, readAt: 6 }
    }
    const older = {
      pullRequests: [
        { ref: 'studio/app#9', url: 'https://github.com/studio/app/pull/9', state: 'open' }
      ],
      issue: { key: 'KAI-9' }
    }
    // A host newer than this cloud says more than it knows; the rest still counts.
    const newer = { ...read, issue: { ...read.issue, later: 'x' } }
    await report({
      epoch: randomUUID(),
      seq: 0,
      records: [item('a', read), item('b', older), item('c', newer)]
    })
    const byId = new Map((await listWork(db, key, account)).map((row) => [row.id, row]))
    expect(byId.get('a')).toMatchObject(read)
    expect(byId.get('b')).toMatchObject(older)
    expect(byId.get('c')).toMatchObject(read)
    expect(JSON.stringify(byId.get('c'))).not.toContain('later')
  })

  it('shows issues of several project tools together, and those of a host that names no tool', async () => {
    const linear = { key: 'ENG-4', tool: { id: 'linear', name: 'Linear' }, project: 'Website' }
    const github = {
      key: 'studio/app#12',
      tool: { id: 'github', name: 'GitHub' },
      project: 'studio/app'
    }
    // A tool this cloud was never told about.
    const newer = { key: 'CEN-1', tool: { id: 'central', name: 'Central' } }
    const older = { key: 'KAI-9' }
    const issues = { a: linear, b: github, c: newer, d: older }
    await report({
      epoch: randomUUID(),
      seq: 0,
      records: Object.entries(issues).map(([id, issue]) => item(id, { issue }))
    })
    const rows = await listWork(db, key, account)
    expect(
      Object.fromEntries(rows.map((row) => [row.id, 'issue' in row ? row.issue : null]))
    ).toEqual(issues)
  })

  it('says which groups of actions a host has on, and nothing for a Kairo that names none', async () => {
    const epoch = randomUUID()
    const host = { name: 'Studio', runsWork: true }
    const seen = async () => (await listReportingHosts(db, account))[0]?.groups
    await report({ epoch, seq: 0, host })
    expect(await seen()).toBeNull()
    await report({ epoch, seq: 1, host: { ...host, groups: ['bots', 'pulls'] } })
    expect(await seen()).toEqual(['bots', 'pulls'])
  })

  it('keeps the other project tools of a host that drops one', async () => {
    const tools = [
      { id: 'linear', name: 'Linear', allows: ['create', 'move', 'comment'] },
      { id: 'miotsu', name: 'Miotsu', allows: ['comment', 'something-new'] }
    ]
    const host = { name: 'Studio', runsWork: true }
    const epoch = randomUUID()
    const seen = async () => (await listReportingHosts(db, account))[0]?.tools
    await report({ epoch, seq: 0, host: { ...host, tools } })
    expect(await seen()).toEqual(tools)
    await report({ epoch, seq: 1, host: { ...host, tools: tools.slice(0, 1) } })
    expect(await seen()).toEqual(tools.slice(0, 1))
    await report({ epoch, seq: 2, host })
    expect(await seen()).toBeNull()
  })

  it('drops everything a revoked host reported and takes nothing more from it', async () => {
    const epoch = randomUUID()
    await report({ epoch, seq: 0, records: [item('a')] })
    await db.withTransaction((tx) => revokeMachine(tx, account, 'm-1'))
    expect(
      (await db.query('SELECT 1 FROM host_work WHERE account_id = $1', [account])).rows
    ).toEqual([])
    expect((await report({ epoch, seq: 1, records: [item('b')] })).status).toBe(403)
    expect(await shown()).toEqual([])
  })

  it('forgets closed work after seven days, even from a host that never returns', async () => {
    const closed = (days: number) => ({ state: 'done', closedAt: Date.now() - days * DAY_MS })
    await report({
      epoch: randomUUID(),
      seq: 0,
      records: [item('open'), item('recent', closed(6)), item('old', closed(8))]
    })
    expect(await shown()).toEqual(['open', 'recent'])
    await runRetention(db)
    const kept = await db.query('SELECT record_id FROM host_work WHERE account_id = $1', [account])
    expect(kept.rows.map((row) => row.record_id).sort()).toEqual(['open', 'recent'])
  })

  it('keeps open work, bots and questions for as long as nothing about them changes', async () => {
    const bot = {
      kind: 'bot',
      id: 'bot:b-1',
      cause: { kind: 'bot', id: 'b-1' },
      name: 'Feature Agent',
      state: 'available'
    }
    const asking = item('asking', { state: 'needs_you', question })
    const epoch = randomUUID()
    await report({ epoch, seq: 0, records: [bot, item('open'), asking] })
    await db.query(
      `UPDATE host_work SET reported_at = reported_at - interval '30 days',
              closed_at = closed_at - interval '30 days' WHERE account_id = $1`,
      [account]
    )
    expect((await report({ epoch, seq: 1 })).status).toBe(204)
    await runRetention(db)
    expect(await shown()).toEqual(['asking', 'bot:b-1', 'open'])
    const asked = (await listWork(db, key, account)).find(({ id }) => id === 'asking')
    expect(asked?.question).toEqual(question)
  })

  it('tells an open page of a change, and hangs up once its session ends', async () => {
    const family = await db.query(
      'INSERT INTO session_families (account_id) VALUES ($1) RETURNING id',
      [account]
    )
    const session = await db.query(
      `INSERT INTO console_sessions (account_id, family_id, token_hash, expires_at)
       VALUES ($1, $2, $3, now() + interval '1 hour') RETURNING id`,
      [account, family.rows[0]?.id, randomBytes(32)]
    )
    const id = String(session.rows[0]?.id)
    const page = new Hono()
    const live = consoleLiveStream({ db, notifier, pingMs: 50 })
    page.get('/live', (c) => live(c, { id, accountId: account }))
    const response = await page.request('/live')
    const reader = (response.body as ReadableStream<Uint8Array>).getReader()
    const decoder = new TextDecoder()
    const readUntil = async (wanted: string): Promise<void> => {
      for (;;) {
        const { done, value } = await reader.read()
        expect(done).toBe(false)
        if (decoder.decode(value).includes(wanted)) {
          return
        }
      }
    }
    await readUntil('event: work')
    await readUntil('still here')
    await report({ epoch: randomUUID(), seq: 0, records: [item('a')] })
    await readUntil('event: work')

    await db.query('UPDATE session_families SET revoked_at = now() WHERE id = $1', [
      family.rows[0]?.id
    ])
    for (;;) {
      if ((await reader.read()).done) {
        break
      }
    }
  })
})
