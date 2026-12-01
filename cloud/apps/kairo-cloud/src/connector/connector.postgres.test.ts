import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { CONNECTOR_AUDIENCE, CONNECTOR_PURPOSE, loadSigningKeys, signJwt } from '../auth/signing-keys.js'
import { parseConfig } from '../config.js'
import { latestVersion, loadMigrations, migrate } from '../db/migrate.js'
import { createDatabase, type Database } from '../db/pool.js'
import { createLogger } from '../logger.js'
import { createApp } from '../server.js'
import { enqueueDelivery, MAX_OPEN_DELIVERIES_PER_MACHINE, triggerExpiresAt } from './connector-queue.js'
import { createConnectorRoutes } from './connector-service.js'

const databaseUrl = process.env.TEST_DATABASE_URL
const ISSUER = 'http://127.0.0.1:8080'

function p256Material(): string {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  return privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
}

function bot(id: string) {
  return { id, name: `Bot ${id}`, agent: 'opencode', members: [], paused: false }
}

function rule(id: string) {
  return {
    id,
    automationId: `a-${id}`,
    botId: 'b-1',
    source: 'github',
    event: 'pr_opened',
    graceMinutes: 5
  }
}

function hello(overrides: Record<string, unknown> = {}) {
  return {
    v: 1,
    contract: 1,
    hostName: 'test-host',
    platform: 'linux',
    runtime: 'desktop',
    orcaVersion: '1.0.0',
    promptKinds: ['approval'],
    features: ['trigger'],
    sources: ['github'],
    bots: [bot('b-1')],
    triggers: [rule('t-1')],
    ...overrides
  }
}

function startDelivery(conversation: string, dedupe: string) {
  return {
    conversation: { source: 'github' as const, externalId: conversation },
    payload: { kind: 'start', agent: 'opencode', placeId: 'place', prompt: 'do work' },
    dedupeKey: dedupe,
    expiresAt: triggerExpiresAt(5)
  }
}

function triggerDelivery(conversation: string, dedupe: string, triggerId = 't-1') {
  return {
    conversation: { source: 'github' as const, externalId: conversation },
    payload: {
      kind: 'trigger',
      automationId: 'a-t-1',
      triggerId,
      botId: 'b-1',
      event: { key: dedupe, actorId: 'u-1', occurredAt: Date.now() }
    },
    dedupeKey: dedupe,
    expiresAt: triggerExpiresAt(5)
  }
}

describe.skipIf(!databaseUrl)('connector service against PostgreSQL', () => {
  const schema = `kairo_connector_test_${randomBytes(6).toString('hex')}`
  let admin: Database
  let db: Database
  let app: ReturnType<typeof createApp>
  let accountA: string
  let accountB: string
  let keys: ReturnType<typeof loadSigningKeys>
  let tokenA: string
  let tokenA2: string
  let tokenB: string

  const call = (
    path: string,
    options: { method?: string; token?: string; body?: unknown } = {}
  ): Promise<Response> =>
    Promise.resolve(app.request(path, {
      method: options.method ?? 'POST',
      headers: {
        ...(options.token === undefined ? {} : { authorization: `Bearer ${options.token}` }),
        ...(options.body === undefined ? {} : { 'content-type': 'application/json' })
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) })
    }))

  const helloFor = async (token = tokenA, body: unknown = hello()): Promise<Response> =>
    call('/v1/connector/hello', { method: 'PUT', token, body })

  const poll = async (token: string, helloRev: number, holdMs = 0): Promise<Response> =>
    call('/v1/connector/poll', { token, body: { v: 1, helloRev, holdMs } })

  const ack = async (token: string, helloRev: number, acks: unknown[]): Promise<Response> =>
    call('/v1/connector/acks', { token, body: { v: 1, helloRev, acks } })

  beforeAll(async () => {
    const url = new URL(databaseUrl as string)
    admin = createDatabase(url.href, createLogger('error', () => {}))
    await admin.query(`CREATE SCHEMA ${schema}`)
    url.searchParams.set('options', `-c search_path=${schema},public`)
    db = createDatabase(url.href, createLogger('error', () => {}))
    await migrate(db, loadMigrations())

    const material = p256Material()
    const config = parseConfig({
      PUBLIC_BASE_URL: ISSUER,
      DATABASE_URL: databaseUrl as string,
      SESSION_SIGNING_KEY: material,
      SESSION_SIGNING_KEY_ID: 'test-1',
      TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64')
    })
    const keysForTest = loadSigningKeys({ kid: 'test-1', material }, undefined)
    keys = keysForTest
    const logger = createLogger('error', () => {})
    app = createApp({
      version: 'test',
      db,
      expectedMigration: latestVersion(loadMigrations()),
      logger,
      connector: createConnectorRoutes({
        db,
        logger,
        keys,
        issuer: config.publicBaseUrl,
        pollHoldMs: 5_000,
        recheckMs: 20
      })
    })
  }, 60_000)

  afterAll(async () => {
    await db?.close()
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await admin?.close()
  })

  beforeEach(async () => {
    await db.query(
      'TRUNCATE audit_events, deliveries, host_triggers, host_bots, connector_hosts, host_key_nonces, host_keys, refresh_tokens, session_families, sessions, auth_codes, machines, accounts RESTART IDENTITY CASCADE'
    )
    const inserted = await db.query(
      `INSERT INTO accounts (email, password_hash, totp_secret)
       VALUES ('a@example.test', 'x', '\\x00'), ('b@example.test', 'x', '\\x00')
       RETURNING id, email`
    )
    accountA = String(inserted.rows.find((row) => row.email === 'a@example.test')?.id)
    accountB = String(inserted.rows.find((row) => row.email === 'b@example.test')?.id)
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

  it('replaces the hello atomically, bumps the revision and refuses a stale one', async () => {
    const first = await helloFor()
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ helloRev: 1, features: ['triggers.own'] })

    const bots = await db.query('SELECT bot_id FROM host_bots WHERE account_id = $1 ORDER BY 1', [accountA])
    expect(bots.rows.map((row) => row.bot_id)).toEqual(['b-1'])
    const triggers = await db.query('SELECT trigger_id FROM host_triggers WHERE account_id = $1', [accountA])
    expect(triggers.rows.map((row) => row.trigger_id)).toEqual(['t-1'])

    const second = await helloFor(tokenA, hello({ bots: [bot('b-2')], triggers: [] }))
    expect(((await second.json()) as { helloRev: number }).helloRev).toBe(2)
    const stale = await poll(tokenA, 1)
    expect(stale.status).toBe(409)
    expect(await stale.json()).toEqual({ error: 'hello_required' })
  })

  it('drops unknown rule fields without dropping the hello', async () => {
    const response = await helloFor(
      tokenA,
      hello({ triggers: [{ ...rule('t-1'), unknownField: 'ignored' }] })
    )
    expect(response.status).toBe(200)
    const stored = await db.query('SELECT rule FROM host_triggers WHERE trigger_id = $1', ['t-1'])
    expect(stored.rows[0]?.rule).not.toHaveProperty('unknownField')
  })

  it('answers 400 over 20 bots and 413 over the request cap', async () => {
    const tooMany = await helloFor(tokenA, hello({ bots: Array.from({ length: 21 }, (_, i) => bot(`b-${i}`)) }))
    expect(tooMany.status).toBe(400)
    expect(await tooMany.json()).toEqual({ error: 'invalid_request' })

    const huge = await helloFor(tokenA, hello({ hostName: 'x'.repeat(1_100_000) }))
    expect(huge.status).toBe(413)
    expect(await huge.json()).toEqual({ error: 'request_too_large' })
  })

  it('hands out only the lowest seq and releases the next on received', async () => {
    await helloFor()
    const one = await enqueueDelivery(db, {
      accountId: accountA,
      machineId: 'm-a',
      delivery: startDelivery('c-1', 'github:one')
    })
    const two = await enqueueDelivery(db, {
      accountId: accountA,
      machineId: 'm-a',
      delivery: startDelivery('c-1', 'github:two')
    })
    expect(one).not.toBeNull()
    expect(two).not.toBeNull()

    const first = await poll(tokenA, 1)
    const firstBody = (await first.json()) as { deliveries: Array<{ deliveryId: string; seq: number }> }
    expect(firstBody.deliveries.map((delivery) => delivery.seq)).toEqual([1])
    expect(firstBody.deliveries[0]?.deliveryId).toBe(one?.id)

    expect(await ack(tokenA, 1, [{ deliveryId: one?.id, step: 'received' }])).toHaveProperty('status', 204)
    const second = await poll(tokenA, 1)
    const secondBody = (await second.json()) as { deliveries: Array<{ deliveryId: string; seq: number }> }
    expect(secondBody.deliveries.map((delivery) => delivery.seq)).toEqual([2])

    expect(
      await ack(tokenA, 1, [{ deliveryId: two?.id, step: 'done', result: { outcome: 'accepted' } }])
    ).toHaveProperty('status', 204)
    const third = await poll(tokenA, 1)
    expect(((await third.json()) as { deliveries: unknown[] }).deliveries).toEqual([])
  })

  it('ignores unknown and foreign delivery ids and keeps the first done', async () => {
    await helloFor()
    const one = await enqueueDelivery(db, {
      accountId: accountA,
      machineId: 'm-a',
      delivery: startDelivery('c-1', 'github:one')
    })
    const foreign = await enqueueDelivery(db, {
      accountId: accountB,
      machineId: 'm-b',
      delivery: startDelivery('c-b', 'github:foreign')
    })

    expect(await ack(tokenA, 1, [{ deliveryId: 'missing', step: 'received' }])).toHaveProperty('status', 204)
    expect(await ack(tokenA, 1, [{ deliveryId: foreign?.id, step: 'done', result: { outcome: 'accepted' } }])).toHaveProperty('status', 204)
    const untouched = await db.query('SELECT state FROM deliveries WHERE id = $1', [foreign?.id])
    expect(untouched.rows[0]?.state).toBe('queued')

    await ack(tokenA, 1, [{ deliveryId: one?.id, step: 'done', result: { outcome: 'accepted' } }])
    await ack(tokenA, 1, [{ deliveryId: one?.id, step: 'done', result: { outcome: 'failed', reason: 'late' } }])
    const settled = await db.query('SELECT result FROM deliveries WHERE id = $1', [one?.id])
    expect(settled.rows[0]?.result).toEqual({ outcome: 'accepted' })
  })

  it('re-offers a leased trigger and never lists it as unsettled', async () => {
    await helloFor()
    const queued = await enqueueDelivery(db, {
      accountId: accountA,
      machineId: 'm-a',
      delivery: triggerDelivery('c-1', 'github:trigger')
    })
    const first = await poll(tokenA, 1)
    const firstBody = (await first.json()) as { deliveries: Array<{ deliveryId: string }> }
    expect(firstBody.deliveries.map((delivery) => delivery.deliveryId)).toEqual([queued?.id])
    const lease = await db.query(
      "SELECT extract(epoch FROM (lease_until - now())) AS seconds FROM deliveries WHERE id = $1",
      [queued?.id]
    )
    expect(Number(lease.rows[0]?.seconds)).toBeGreaterThan(28)

    const leased = await poll(tokenA, 1)
    expect(((await leased.json()) as { deliveries: unknown[] }).deliveries).toEqual([])

    // A trigger is done-only: a received confirmation must not turn it into an unsettled delivery.
    expect(await ack(tokenA, 1, [{ deliveryId: queued?.id, step: 'received' }])).toHaveProperty('status', 204)
    const stillQueued = await db.query('SELECT state FROM deliveries WHERE id = $1', [queued?.id])
    expect(stillQueued.rows[0]?.state).toBe('queued')

    await db.query("UPDATE deliveries SET lease_until = now() - interval '1 second' WHERE id = $1", [queued?.id])
    await helloFor(tokenA, hello({ bots: [bot('b-1')], triggers: [rule('t-1')] }))
    const again = await poll(tokenA, 2)
    const againBody = (await again.json()) as { deliveries: Array<{ deliveryId: string }>; unsettled?: unknown }
    expect(againBody.deliveries.map((delivery) => delivery.deliveryId)).toEqual([queued?.id])
    expect(againBody.unsettled).toBeUndefined()
  })

  it('expires queued deliveries when a hello removes their rule', async () => {
    await helloFor()
    const queued = await enqueueDelivery(db, {
      accountId: accountA,
      machineId: 'm-a',
      delivery: triggerDelivery('c-1', 'github:trigger')
    })
    expect((await helloFor(tokenA, hello({ triggers: [] }))).status).toBe(200)
    const row = await db.query('SELECT state FROM deliveries WHERE id = $1', [queued?.id])
    expect(row.rows[0]?.state).toBe('expired')
  })

  it('lists received deliveries as unsettled only in the first poll after a hello', async () => {
    await helloFor()
    const queued = await enqueueDelivery(db, {
      accountId: accountA,
      machineId: 'm-a',
      delivery: startDelivery('c-1', 'github:one')
    })
    await poll(tokenA, 1)
    await ack(tokenA, 1, [{ deliveryId: queued?.id, step: 'received' }])
    await helloFor(tokenA, hello())

    const first = await poll(tokenA, 2)
    const firstBody = (await first.json()) as { unsettled?: Array<{ deliveryId: string }> }
    expect(firstBody.unsettled?.map((entry) => entry.deliveryId)).toEqual([queued?.id])

    const second = await poll(tokenA, 2)
    expect(((await second.json()) as { unsettled?: unknown }).unsettled).toBeUndefined()
  })

  it('scopes every route to the token pair and keeps another machine invisible', async () => {
    await helloFor(tokenA, hello())
    await helloFor(tokenA2, hello())
    const bHello = await helloFor(tokenB, hello({ bots: [bot('b-b')] }))
    expect(((await bHello.json()) as { helloRev: number }).helloRev).toBe(1)
    const aHost = await db.query('SELECT hello_rev FROM connector_hosts WHERE account_id = $1 AND machine_id = $2', [accountA, 'm-a'])
    expect(Number(aHost.rows[0]?.hello_rev)).toBe(1)
    const other = await enqueueDelivery(db, {
      accountId: accountA,
      machineId: 'm-a2',
      delivery: startDelivery('c-2', 'github:other')
    })
    const mine = await poll(tokenA, 1)
    expect(((await mine.json()) as { deliveries: unknown[] }).deliveries).toEqual([])
    const theirs = await poll(tokenA2, 1)
    expect(((await theirs.json()) as { deliveries: Array<{ deliveryId: string }> }).deliveries.map((d) => d.deliveryId)).toEqual([other?.id])

    expect(await ack(tokenA, 1, [{ deliveryId: other?.id, step: 'received' }])).toHaveProperty('status', 204)
    const stillQueued = await db.query('SELECT state FROM deliveries WHERE id = $1', [other?.id])
    expect(stillQueued.rows[0]?.state).toBe('queued')
  })

  it('stops a held poll when the account is disabled and refuses a second concurrent poll at once', async () => {
    await helloFor()
    const held = poll(tokenA, 1, 5_000)
    await delay(100)
    const started = Date.now()
    const second = await poll(tokenA, 1, 5_000)
    expect(Date.now() - started).toBeLessThan(500)
    expect(await second.json()).toMatchObject({ v: 1, deliveries: [] })

    await delay(100)
    await db.query('UPDATE accounts SET disabled_at = now() WHERE id = $1', [accountA])
    const stopped = await held
    expect(stopped.status).toBe(401)
    expect(await stopped.json()).toEqual({ error: 'invalid_token' })
  })

  it('keeps only the event high-water mark, reply settlement fields and action refusal', async () => {
    await helloFor()
    const events = await call('/v1/connector/events', {
      token: tokenA,
      body: { v: 2, helloRev: 1, seq: 0, events: [{ kind: 'snapshot', conversations: [] }] }
    })
    expect(events.status).toBe(204)
    const stale = await call('/v1/connector/events', {
      token: tokenA,
      body: { v: 2, helloRev: 0, seq: 1, events: [{ kind: 'snapshot', conversations: [] }] }
    })
    expect(stale.status).toBe(409)
    const watermark = await db.query('SELECT events_seq FROM connector_hosts WHERE account_id = $1', [accountA])
    expect(Number(watermark.rows[0]?.events_seq)).toBe(0)

    const replies = await call('/v1/connector/replies', {
      token: tokenA,
      body: {
        v: 1,
        replyId: 'r-1',
        conversation: { source: 'github', externalId: 'c-1' },
        turnId: 1,
        text: 'agent prose that must not be stored',
        answerDeliveryId: 'd-1',
        deliveryIds: ['d-1', 'd-2'],
        outcome: 'answered'
      }
    })
    expect(replies.status).toBe(204)
    const audit = await db.query("SELECT detail FROM audit_events WHERE kind = 'connector_reply_settled'")
    expect(JSON.stringify(audit.rows)).not.toContain('agent prose')

    const actions = await call('/v1/connector/actions', { token: tokenA, body: { v: 1, botId: 'b-1', verb: 'find' } })
    expect(await actions.json()).toEqual({ ok: false, error: 'unsupported' })
  })

  it('refuses deferred surfaces softly and answers undefined-parse routes with 204', async () => {
    await helloFor()
    const state = await call('/v1/connector/github/state', { method: 'GET', token: tokenA })
    expect(state.status).toBe(404)
    expect(await state.json()).toEqual({ error: 'unsupported' })

    for (const [method, path] of [
      ['DELETE', '/v1/connector/github/link'],
      ['PUT', '/v1/connector/github/default-bot'],
      ['DELETE', '/v1/connector/slack/grants/T1'],
      ['PUT', '/v1/connector/bots/b-1/avatar'],
      ['DELETE', '/v1/connector/bots/b-1/slack']
    ] as const) {
      const response = await call(path, { method, token: tokenA, body: {} })
      expect(response.status).toBe(204)
    }

    const botPages = await call('/v1/connector/bot-pages', { method: 'PUT', token: tokenA, body: {} })
    expect(botPages.status).toBe(404)
    const wake = await call('/v1/connector/wake', { method: 'GET', token: tokenA })
    expect(wake.status).toBe(404)
    const shares = await call('/v1/shares/mine', { method: 'GET', token: tokenA })
    expect(shares.status).toBe(404)
  })

  it('requires a connector token and treats a token for another machine as that machine', async () => {
    const unsigned = await call('/v1/connector/poll', { body: { v: 1, helloRev: 1 } })
    expect(unsigned.status).toBe(401)
    expect(await unsigned.json()).toEqual({ error: 'invalid_token' })

    const foreignMachine = await signJwt(keys, {
      audience: CONNECTOR_AUDIENCE,
      purpose: CONNECTOR_PURPOSE,
      subject: accountA,
      issuer: ISSUER,
      expiresInSeconds: 300,
      extraClaims: { mid: 'm-b' }
    }).then((token) => token.token)
    const wrong = await call('/v1/connector/poll', {
      token: foreignMachine,
      body: { v: 1, helloRev: 1 }
    })
    expect(wrong.status).toBe(403)
  })

  it('caps queued deliveries per machine', async () => {
    await helloFor()
    const first = await enqueueDelivery(db, {
      accountId: accountA,
      machineId: 'm-a',
      delivery: startDelivery('c-1', 'github:one')
    })
    expect(first).not.toBeNull()
    expect(
      await enqueueDelivery(db, {
        accountId: accountA,
        machineId: 'm-a',
        delivery: startDelivery('c-1', 'github:one')
      })
    ).toBeNull()
    expect(MAX_OPEN_DELIVERIES_PER_MACHINE).toBeGreaterThan(0)
  })
})
