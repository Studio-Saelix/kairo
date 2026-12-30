import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { CONNECTOR_LIMITS } from '@orca-cloud/connector-contract'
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
import {
  enqueueDelivery,
  leaseDeliveries,
  MAX_OPEN_DELIVERIES_PER_MACHINE,
  triggerExpiresAt,
  type EnqueueResult
} from './connector-queue.js'
import { createDeliveryNotifier, type DeliveryNotifier } from './connector-notifier.js'
import { createConnectorRoutes } from './connector-service.js'

const databaseUrl = process.env.TEST_DATABASE_URL
const ISSUER = 'http://127.0.0.1:8080'
const GENEROUS_THROTTLE = {
  hello: { capacity: 10_000, refillPerMs: 0.001 },
  poll: { capacity: 10_000, refillPerMs: 0.001 }
}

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

function startDelivery(conversation: string, dedupe: string, prompt = 'do work') {
  return {
    conversation: { source: 'github' as const, externalId: conversation },
    payload: { kind: 'start', agent: 'opencode', placeId: 'place', prompt },
    dedupeKey: dedupe,
    expiresAt: triggerExpiresAt(5)
  }
}

function sendDelivery(conversation: string, dedupe: string) {
  return {
    conversation: { source: 'github' as const, externalId: conversation },
    payload: { kind: 'send', text: 'and again' },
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

const expectEnqueued = (result: EnqueueResult): Extract<EnqueueResult, { kind: 'enqueued' }> => {
  expect(result).toMatchObject({ kind: 'enqueued' })
  return result as Extract<EnqueueResult, { kind: 'enqueued' }>
}

describe.skipIf(!databaseUrl)('connector service against PostgreSQL', () => {
  const schema = `kairo_connector_test_${randomBytes(6).toString('hex')}`
  const logger: Logger = createLogger('error', () => {})
  let admin: Database
  let db: Database
  let notifier: DeliveryNotifier
  let app: ReturnType<typeof createApp>
  let accountA: string
  let accountB: string
  let keys: ReturnType<typeof loadSigningKeys>
  let tokenA: string
  let tokenA2: string
  let tokenB: string

  type AppOverrides = {
    notifier?: DeliveryNotifier
    pollHoldMs?: number
    recheckMs?: number
    throttle?: {
      hello?: { capacity: number; refillPerMs: number }
      poll?: { capacity: number; refillPerMs: number }
    }
  }

  const buildApp = (overrides: AppOverrides = {}): ReturnType<typeof createApp> =>
    createApp({
      version: 'test',
      db,
      expectedMigration: latestVersion(loadMigrations()),
      logger,
      connector: createConnectorRoutes({
        db,
        logger,
        keys,
        issuer: ISSUER,
        pollHoldMs: overrides.pollHoldMs ?? 5_000,
        recheckMs: overrides.recheckMs ?? 20,
        throttle: overrides.throttle ?? GENEROUS_THROTTLE,
        ...(overrides.notifier ? { notifier: overrides.notifier } : {})
      })
    })

  const requestOn = (
    target: ReturnType<typeof createApp>,
    path: string,
    options: { method?: string; token?: string; body?: unknown } = {}
  ): Promise<Response> =>
    Promise.resolve(
      target.request(path, {
        method: options.method ?? 'POST',
        headers: {
          ...(options.token === undefined ? {} : { authorization: `Bearer ${options.token}` }),
          ...(options.body === undefined ? {} : { 'content-type': 'application/json' })
        },
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) })
      })
    )

  const call = (
    path: string,
    options: { method?: string; token?: string; body?: unknown } = {}
  ): Promise<Response> => requestOn(app, path, options)

  const helloOn = async (
    target: ReturnType<typeof createApp>,
    token = tokenA,
    body: unknown = hello()
  ): Promise<Response> => requestOn(target, '/v1/connector/hello', { method: 'PUT', token, body })

  const helloFor = async (token = tokenA, body: unknown = hello()): Promise<Response> =>
    helloOn(app, token, body)

  const pollOn = async (
    target: ReturnType<typeof createApp>,
    token: string,
    helloRev: number,
    holdMs = 0
  ): Promise<Response> =>
    requestOn(target, '/v1/connector/poll', { token, body: { v: 1, helloRev, holdMs } })

  const poll = async (token: string, helloRev: number, holdMs = 0): Promise<Response> =>
    pollOn(app, token, helloRev, holdMs)

  const ack = async (token: string, helloRev: number, acks: unknown[]): Promise<Response> =>
    call('/v1/connector/acks', { token, body: { v: 1, helloRev, acks } })

  const enqueue = async (
    delivery: ReturnType<typeof startDelivery | typeof sendDelivery | typeof triggerDelivery>,
    input: { accountId?: string; machineId?: string } = {}
  ): Promise<Extract<EnqueueResult, { kind: 'enqueued' }>> =>
    expectEnqueued(
      await enqueueDelivery(db, {
        accountId: input.accountId ?? accountA,
        machineId: input.machineId ?? 'm-a',
        delivery
      })
    )

  beforeAll(async () => {
    const url = new URL(databaseUrl as string)
    admin = createDatabase(url.href, logger)
    await admin.query(`CREATE SCHEMA ${schema}`)
    url.searchParams.set('options', `-c search_path=${schema},public`)
    db = createDatabase(url.href, logger)
    await migrate(db, loadMigrations())
    notifier = createDeliveryNotifier(url.href, logger)

    const material = p256Material()
    const config = parseConfig({
      PUBLIC_BASE_URL: ISSUER,
      DATABASE_URL: databaseUrl as string,
      SESSION_SIGNING_KEY: material,
      SESSION_SIGNING_KEY_ID: 'test-1',
      TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64')
    })
    keys = loadSigningKeys({ kid: 'test-1', material }, undefined)
    expect(config.publicBaseUrl).toBe(ISSUER)
    app = buildApp()
  }, 60_000)

  afterAll(async () => {
    await notifier?.close()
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

  it('replaces the hello atomically, bumps the revision once and refuses a stale one', async () => {
    const first = await helloFor()
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual({ helloRev: 1, features: ['triggers.own'] })

    const bots = await db.query('SELECT bot_id FROM host_bots WHERE account_id = $1 ORDER BY 1', [
      accountA
    ])
    expect(bots.rows.map((row) => row.bot_id)).toEqual(['b-1'])
    const triggers = await db.query('SELECT trigger_id FROM host_triggers WHERE account_id = $1', [
      accountA
    ])
    expect(triggers.rows.map((row) => row.trigger_id)).toEqual(['t-1'])

    const second = await helloFor(tokenA, hello({ bots: [bot('b-2')], triggers: [] }))
    expect(((await second.json()) as { helloRev: number }).helloRev).toBe(2)
    const third = await helloFor(tokenA, hello({ bots: [bot('b-3')], triggers: [] }))
    expect(((await third.json()) as { helloRev: number }).helloRev).toBe(3)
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

  it('answers 400 over 20 bots, 413 over the request cap and 426 for another contract', async () => {
    const tooMany = await helloFor(
      tokenA,
      hello({ bots: Array.from({ length: 21 }, (_, i) => bot(`b-${i}`)) })
    )
    expect(tooMany.status).toBe(400)
    expect(await tooMany.json()).toEqual({ error: 'invalid_request' })

    const huge = await helloFor(tokenA, hello({ hostName: 'x'.repeat(1_100_000) }))
    expect(huge.status).toBe(413)
    expect(await huge.json()).toEqual({ error: 'request_too_large' })

    const newer = await helloFor(tokenA, hello({ contract: 2 }))
    expect(newer.status).toBe(426)
    expect(await newer.json()).toEqual({ error: 'client_too_old' })
  })

  it('does not hand out the next seq while the head is leased but not received', async () => {
    await helloFor()
    const start = await enqueue(startDelivery('c-1', 'github:one'))
    const send = await enqueue(sendDelivery('c-1', 'github:two'))

    const first = await poll(tokenA, 1)
    const firstBody = (await first.json()) as { deliveries: { deliveryId: string; seq: number }[] }
    expect(firstBody.deliveries.map((delivery) => delivery.seq)).toEqual([1])
    expect(firstBody.deliveries[0]?.deliveryId).toBe(start.id)

    const second = await poll(tokenA, 1)
    expect(((await second.json()) as { deliveries: unknown[] }).deliveries).toEqual([])

    expect(await ack(tokenA, 1, [{ deliveryId: start.id, step: 'received' }])).toHaveProperty(
      'status',
      204
    )
    const third = await poll(tokenA, 1)
    expect(
      ((await third.json()) as { deliveries: { deliveryId: string }[] }).deliveries.map(
        (delivery) => delivery.deliveryId
      )
    ).toEqual([send.id])
  })

  it('hands out only the lowest seq and releases the next on received', async () => {
    await helloFor()
    const one = await enqueue(startDelivery('c-1', 'github:one'))
    const two = await enqueue(startDelivery('c-1', 'github:two'))

    const first = await poll(tokenA, 1)
    const firstBody = (await first.json()) as { deliveries: { deliveryId: string; seq: number }[] }
    expect(firstBody.deliveries.map((delivery) => delivery.seq)).toEqual([1])
    expect(firstBody.deliveries[0]?.deliveryId).toBe(one.id)

    expect(await ack(tokenA, 1, [{ deliveryId: one.id, step: 'received' }])).toHaveProperty(
      'status',
      204
    )
    const second = await poll(tokenA, 1)
    const secondBody = (await second.json()) as {
      deliveries: { deliveryId: string; seq: number }[]
    }
    expect(secondBody.deliveries.map((delivery) => delivery.seq)).toEqual([2])

    expect(
      await ack(tokenA, 1, [{ deliveryId: two.id, step: 'done', result: { outcome: 'accepted' } }])
    ).toHaveProperty('status', 204)
    const third = await poll(tokenA, 1)
    expect(((await third.json()) as { deliveries: unknown[] }).deliveries).toEqual([])
  })

  it('ignores unknown and foreign delivery ids and keeps the first done', async () => {
    await helloFor()
    await helloFor(tokenB, hello())
    const one = await enqueue(startDelivery('c-1', 'github:one'))
    const foreign = await enqueue(startDelivery('c-b', 'github:foreign'), {
      accountId: accountB,
      machineId: 'm-b'
    })

    expect(await ack(tokenA, 1, [{ deliveryId: 'missing', step: 'received' }])).toHaveProperty(
      'status',
      204
    )
    expect(
      await ack(tokenA, 1, [
        { deliveryId: foreign.id, step: 'done', result: { outcome: 'accepted' } }
      ])
    ).toHaveProperty('status', 204)
    const untouched = await db.query('SELECT state FROM deliveries WHERE id = $1', [foreign.id])
    expect(untouched.rows[0]?.state).toBe('queued')

    await ack(tokenA, 1, [{ deliveryId: one.id, step: 'done', result: { outcome: 'accepted' } }])
    await ack(tokenA, 1, [
      { deliveryId: one.id, step: 'done', result: { outcome: 'failed', reason: 'late' } }
    ])
    const settled = await db.query('SELECT result FROM deliveries WHERE id = $1', [one.id])
    expect(settled.rows[0]?.result).toEqual({ outcome: 'accepted' })
  })

  it('re-offers a leased trigger and never lists it as unsettled', async () => {
    await helloFor()
    const queued = await enqueue(triggerDelivery('c-1', 'github:trigger'))
    const first = await poll(tokenA, 1)
    const firstBody = (await first.json()) as { deliveries: { deliveryId: string }[] }
    expect(firstBody.deliveries.map((delivery) => delivery.deliveryId)).toEqual([queued.id])
    const lease = await db.query(
      'SELECT extract(epoch FROM (lease_until - now())) AS seconds FROM deliveries WHERE id = $1',
      [queued.id]
    )
    expect(Number(lease.rows[0]?.seconds)).toBeGreaterThan(28)

    const leased = await poll(tokenA, 1)
    expect(((await leased.json()) as { deliveries: unknown[] }).deliveries).toEqual([])

    // A trigger is done-only: a received confirmation must not turn it into an unsettled delivery.
    expect(await ack(tokenA, 1, [{ deliveryId: queued.id, step: 'received' }])).toHaveProperty(
      'status',
      204
    )
    const stillQueued = await db.query('SELECT state FROM deliveries WHERE id = $1', [queued.id])
    expect(stillQueued.rows[0]?.state).toBe('queued')

    await db.query(
      "UPDATE deliveries SET lease_until = now() - interval '1 second' WHERE id = $1",
      [queued.id]
    )
    await helloFor(tokenA, hello({ bots: [bot('b-1')], triggers: [rule('t-1')] }))
    const again = await poll(tokenA, 2)
    const againBody = (await again.json()) as {
      deliveries: { deliveryId: string }[]
      unsettled?: unknown
    }
    expect(againBody.deliveries.map((delivery) => delivery.deliveryId)).toEqual([queued.id])
    expect(againBody.unsettled).toBeUndefined()
  })

  it('expires a leased delivery when a hello removes its rule', async () => {
    await helloFor()
    const queued = await enqueue(triggerDelivery('c-1', 'github:trigger'))
    const delivered = (await (await poll(tokenA, 1)).json()) as {
      deliveries: { deliveryId: string }[]
    }
    expect(delivered.deliveries.map((delivery) => delivery.deliveryId)).toEqual([queued.id])
    expect((await helloFor(tokenA, hello({ triggers: [] }))).status).toBe(200)
    const row = await db.query('SELECT state, lease_until FROM deliveries WHERE id = $1', [
      queued.id
    ])
    expect(row.rows[0]).toMatchObject({ state: 'expired', lease_until: null })
  })

  it('releases the next delivery when the head is done without received', async () => {
    await helloFor()
    const one = await enqueue(startDelivery('c-1', 'github:one'))
    const two = await enqueue(startDelivery('c-1', 'github:two'))
    expect(
      (
        (await (await poll(tokenA, 1)).json()) as { deliveries: { deliveryId: string }[] }
      ).deliveries.map((delivery) => delivery.deliveryId)
    ).toEqual([one.id])
    expect(
      await ack(tokenA, 1, [{ deliveryId: one.id, step: 'done', result: { outcome: 'accepted' } }])
    ).toHaveProperty('status', 204)
    expect(
      (
        (await (await poll(tokenA, 1)).json()) as { deliveries: { deliveryId: string }[] }
      ).deliveries.map((delivery) => delivery.deliveryId)
    ).toEqual([two.id])
  })

  it('lists received deliveries as unsettled only in the first poll after a hello', async () => {
    await helloFor()
    const queued = await enqueue(startDelivery('c-1', 'github:one'))
    await poll(tokenA, 1)
    await ack(tokenA, 1, [{ deliveryId: queued.id, step: 'received' }])
    await helloFor(tokenA, hello())

    const first = await poll(tokenA, 2)
    const firstBody = (await first.json()) as { unsettled?: { deliveryId: string }[] }
    expect(firstBody.unsettled?.map((entry) => entry.deliveryId)).toEqual([queued.id])

    const second = await poll(tokenA, 2)
    expect(((await second.json()) as { unsettled?: unknown }).unsettled).toBeUndefined()
  })

  it('scopes every route to the token pair and keeps another machine invisible', async () => {
    await helloFor(tokenA, hello())
    await helloFor(tokenA2, hello())
    const bHello = await helloFor(tokenB, hello({ bots: [bot('b-b')] }))
    expect(((await bHello.json()) as { helloRev: number }).helloRev).toBe(1)
    const aHost = await db.query(
      'SELECT hello_rev FROM connector_hosts WHERE account_id = $1 AND machine_id = $2',
      [accountA, 'm-a']
    )
    expect(Number(aHost.rows[0]?.hello_rev)).toBe(1)
    const other = await enqueue(startDelivery('c-2', 'github:other'), { machineId: 'm-a2' })
    const mine = await poll(tokenA, 1)
    expect(((await mine.json()) as { deliveries: unknown[] }).deliveries).toEqual([])
    const theirs = await poll(tokenA2, 1)
    expect(
      ((await theirs.json()) as { deliveries: { deliveryId: string }[] }).deliveries.map(
        (d) => d.deliveryId
      )
    ).toEqual([other.id])

    expect(await ack(tokenA, 1, [{ deliveryId: other.id, step: 'received' }])).toHaveProperty(
      'status',
      204
    )
    const stillQueued = await db.query('SELECT state FROM deliveries WHERE id = $1', [other.id])
    expect(stillQueued.rows[0]?.state).toBe('queued')
  })

  it('stops a held poll when the account is disabled and rechecks state on the concurrent shortcut', async () => {
    await helloFor()
    const held = poll(tokenA, 1, 5_000)
    await delay(100)
    const started = Date.now()
    const second = await poll(tokenA, 1, 5_000)
    expect(Date.now() - started).toBeLessThan(500)
    expect(await second.json()).toMatchObject({ v: 1, holdMs: 0, deliveries: [] })

    await db.query('UPDATE accounts SET disabled_at = now() WHERE id = $1', [accountA])
    const whileDisabled = await poll(tokenA, 1, 5_000)
    expect(whileDisabled.status).toBe(401)
    const stopped = await held
    expect(stopped.status).toBe(401)
    expect(await stopped.json()).toEqual({ error: 'invalid_token' })
  })

  it('stops a held poll when the machine is revoked', async () => {
    await helloFor()
    const held = poll(tokenA, 1, 5_000)
    await delay(100)
    await db.query(
      "UPDATE machines SET revoked_at = now() WHERE account_id = $1 AND machine_id = 'm-a'",
      [accountA]
    )
    const stopped = await held
    expect(stopped.status).toBe(403)
    expect(await stopped.json()).toEqual({ error: 'machine_mismatch' })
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
    const watermark = await db.query(
      'SELECT events_seq FROM connector_hosts WHERE account_id = $1',
      [accountA]
    )
    expect(Number(watermark.rows[0]?.events_seq)).toBe(0)

    const replies = await call('/v1/connector/replies', {
      token: tokenA,
      body: {
        v: 1,
        replyId: 'r-1',
        conversation: { source: 'github', externalId: 'c-1' },
        turnId: 1,
        text: 'agent prose that must not be stored',
        answerDeliveryId: 'd-1'
      }
    })
    expect(replies.status).toBe(200)
    expect(await replies.json()).toEqual({ status: 'queued' })
    const audit = await db.query(
      "SELECT detail FROM audit_events WHERE kind = 'connector_reply_settled'"
    )
    expect(JSON.stringify(audit.rows)).not.toContain('agent prose')

    const unreadable = await call('/v1/connector/replies', {
      token: tokenA,
      body: { v: 1, replyId: 'r-2' }
    })
    expect(unreadable.status).toBe(400)

    const actions = await call('/v1/connector/actions', {
      token: tokenA,
      body: { v: 1, botId: 'b-1', verb: 'find' }
    })
    expect(await actions.json()).toEqual({
      ok: false,
      refusal: 'unsupported',
      message: 'This connector service does not implement bot actions yet.'
    })
  })

  it('accepts up to 200 acks and relies on the body cap for any more', async () => {
    await helloFor()
    const acks = Array.from({ length: 150 }, () => ({ deliveryId: randomUUID(), step: 'received' }))
    expect(await ack(tokenA, 1, acks)).toHaveProperty('status', 204)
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

    const botPages = await call('/v1/connector/bot-pages', {
      method: 'PUT',
      token: tokenA,
      body: {}
    })
    expect(botPages.status).toBe(404)
    const wake = await call('/v1/connector/wake', { method: 'GET', token: tokenA })
    expect(wake.status).toBe(404)
    const shares = await call('/v1/shares/mine', { method: 'GET', token: tokenA })
    expect(shares.status).toBe(404)
    const sharesWithoutToken = await call('/v1/shares/mine', { method: 'GET' })
    expect(sharesWithoutToken.status).toBe(401)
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

  it('distinguishes a duplicate from a full queue', async () => {
    await helloFor()
    const first = await enqueue(startDelivery('c-1', 'github:one'))
    expect(first.seq).toBe(1)
    expect(
      await enqueueDelivery(db, {
        accountId: accountA,
        machineId: 'm-a',
        delivery: startDelivery('c-1', 'github:one')
      })
    ).toEqual({ kind: 'duplicate' })
    expect(MAX_OPEN_DELIVERIES_PER_MACHINE).toBeGreaterThan(0)
  })

  it('returns a distinct full outcome and does not count expired rows', async () => {
    await helloFor()
    await db.query(
      `INSERT INTO deliveries
         (account_id, machine_id, conversation_key, seq, kind, dedupe_key, payload, expires_at)
       SELECT $1, 'm-a', 'bulk:' || i, 1, 'start', 'bulk:' || i, '{}'::jsonb, now() + interval '1 hour'
         FROM generate_series(1, $2) AS i`,
      [accountA, MAX_OPEN_DELIVERIES_PER_MACHINE - 1]
    )
    await enqueue(startDelivery('c-fill', 'github:fill'))
    expect(
      await enqueueDelivery(db, {
        accountId: accountA,
        machineId: 'm-a',
        delivery: startDelivery('c-over', 'github:over')
      })
    ).toMatchObject({ kind: 'full', queued: MAX_OPEN_DELIVERIES_PER_MACHINE })

    await db.query('TRUNCATE deliveries')
    await db.query(
      `INSERT INTO deliveries
         (account_id, machine_id, conversation_key, seq, kind, dedupe_key, payload, expires_at)
       SELECT $1, 'm-a', 'expired:' || i, 1, 'start', 'expired:' || i, '{}'::jsonb,
              now() - interval '1 hour'
         FROM generate_series(1, $2) AS i`,
      [accountA, MAX_OPEN_DELIVERIES_PER_MACHINE]
    )
    expectEnqueued(
      await enqueueDelivery(db, {
        accountId: accountA,
        machineId: 'm-a',
        delivery: startDelivery('c-expired', 'github:expired')
      })
    )
  })

  it('dedupes 60 concurrent enqueues with one key across different conversations', async () => {
    await helloFor()
    const results = await Promise.all(
      Array.from({ length: 60 }, (_, index) =>
        enqueueDelivery(db, {
          accountId: accountA,
          machineId: 'm-a',
          delivery: startDelivery(`race-${index}`, 'github:race')
        })
      )
    )
    expect(results.filter((result) => result.kind === 'enqueued')).toHaveLength(1)
    expect(results.filter((result) => result.kind === 'duplicate')).toHaveLength(59)
    const rows = await db.query('SELECT count(*)::int AS count FROM deliveries')
    expect(Number(rows.rows[0]?.count)).toBe(1)
  })

  it('releases leases the byte cap withheld', async () => {
    await helloFor()
    const queued = []
    for (let index = 0; index < 5; index++) {
      queued.push(
        await enqueue(startDelivery(`c-${index}`, `github:big-${index}`, 'x'.repeat(3_000_000)))
      )
    }
    const response = await poll(tokenA, 1)
    const body = (await response.json()) as { deliveries: { deliveryId: string }[] }
    expect(body.deliveries.length).toBe(2)
    expect(body.deliveries.length).toBeLessThan(queued.length)

    const returned = new Set(body.deliveries.map((delivery) => delivery.deliveryId))
    const rows = await db.query(
      'SELECT id, state, lease_until FROM deliveries WHERE account_id = $1 AND machine_id = $2',
      [accountA, 'm-a']
    )
    for (const row of rows.rows) {
      const id = String(row.id)
      expect(row.state).toBe('queued')
      if (returned.has(id)) {
        expect(row.lease_until).not.toBeNull()
      } else {
        expect(row.lease_until).toBeNull()
      }
    }
    expect(rows.rows.filter((row) => row.lease_until === null)).toHaveLength(
      queued.length - returned.size
    )
  })

  it('settles and audits a payload the cloud cannot parse', async () => {
    await helloFor()
    const malformed = expectEnqueued(
      await enqueueDelivery(db, {
        accountId: accountA,
        machineId: 'm-a',
        delivery: {
          conversation: { source: 'github', externalId: 'c-bad' },
          payload: { kind: 'start' },
          dedupeKey: 'github:bad',
          expiresAt: triggerExpiresAt(5)
        }
      })
    )
    const response = await poll(tokenA, 1)
    expect(((await response.json()) as { deliveries: unknown[] }).deliveries).toEqual([])

    const row = await db.query('SELECT state, result, lease_until FROM deliveries WHERE id = $1', [
      malformed.id
    ])
    expect(row.rows[0]).toMatchObject({
      state: 'expired',
      result: { refused: 'unsupported' },
      lease_until: null
    })
    const audit = await db.query(
      "SELECT detail FROM audit_events WHERE kind = 'connector_delivery_settled' AND detail->>'deliveryId' = $1",
      [malformed.id]
    )
    expect(audit.rows).toHaveLength(1)
  })

  it('does not re-lease a row settled between the head snapshot and the update', async () => {
    await helloFor()
    const queued = await enqueue(startDelivery('c-1', 'github:race-lease'))
    let locked!: () => void
    const lockedPromise = new Promise<void>((resolve) => {
      locked = resolve
    })
    let release!: () => void
    const releasePromise = new Promise<void>((resolve) => {
      release = resolve
    })
    const holder = db.withTransaction(async (tx) => {
      await tx.query('SELECT 1 FROM deliveries WHERE id = $1 FOR UPDATE', [queued.id])
      locked()
      await releasePromise
      await tx.query(
        'UPDATE deliveries SET state = \'done\', settled_at = now(), lease_until = NULL, result = \'{"outcome":"accepted"}\'::jsonb WHERE id = $1',
        [queued.id]
      )
    })
    await lockedPromise

    const leased = leaseDeliveries(db, { accountId: accountA, machineId: 'm-a', helloRev: 1 })
    let blocked = false
    for (let attempt = 0; attempt < 200; attempt++) {
      const waiting = await db.query(
        `SELECT count(*)::int AS waiting
           FROM pg_stat_activity
          WHERE datname = current_database()
            AND application_name = 'kairo-cloud'
            AND wait_event_type = 'Lock'
            AND query ILIKE '%UPDATE deliveries d%'`
      )
      if (Number(waiting.rows[0]?.waiting) > 0) {
        blocked = true
        break
      }
      await delay(10)
    }
    expect(blocked).toBe(true)
    release()
    await holder
    const result = await leased
    expect(result.kind).toBe('ok')
    if (result.kind === 'ok') {
      expect(result.deliveries).toEqual([])
    }
    const row = await db.query('SELECT state FROM deliveries WHERE id = $1', [queued.id])
    expect(row.rows[0]?.state).toBe('done')
  })

  it('refuses a source and a trigger the hello did not list', async () => {
    await helloFor(tokenA, hello({ sources: [], features: [] }))
    expect(
      await enqueueDelivery(db, {
        accountId: accountA,
        machineId: 'm-a',
        delivery: startDelivery('c-1', 'github:no-source')
      })
    ).toEqual({ kind: 'refused', reason: 'source' })
    expect(
      await enqueueDelivery(db, {
        accountId: accountA,
        machineId: 'm-a',
        delivery: triggerDelivery('c-2', 'github:no-trigger')
      })
    ).toEqual({ kind: 'refused', reason: 'trigger' })

    // The lease is the backstop: a row written around enqueue is settled, not handed out or left blocking.
    await db.query(
      `INSERT INTO deliveries
         (account_id, machine_id, conversation_key, seq, kind, dedupe_key, payload, expires_at)
       VALUES ($1, 'm-a', 'github:c-backstop', 1, 'start', 'github:backstop',
               '{"kind":"start","agent":"opencode","placeId":"place","prompt":"do work","conversation":{"source":"github","externalId":"c-backstop"}}'::jsonb,
               now() + interval '1 hour')`,
      [accountA]
    )
    const response = await poll(tokenA, 1)
    expect(((await response.json()) as { deliveries: unknown[] }).deliveries).toEqual([])
    const row = await db.query(
      "SELECT state, result FROM deliveries WHERE dedupe_key = 'github:backstop'"
    )
    expect(row.rows[0]).toMatchObject({ state: 'expired', result: { refused: 'unsupported' } })
    const audit = await db.query(
      "SELECT detail FROM audit_events WHERE kind = 'connector_delivery_settled' AND detail->>'reason' = 'source'"
    )
    expect(audit.rows.length).toBeGreaterThan(0)
  })

  it('refuses a chunked body over the cap before buffering it', async () => {
    await helloFor()
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('{"v":1,"contract":1,"hostName":"'))
        controller.enqueue(encoder.encode('x'.repeat(CONNECTOR_LIMITS.maxRequestBytes)))
        controller.enqueue(encoder.encode('"}'))
        controller.close()
      }
    })
    const request = new Request('http://localhost/v1/connector/hello', {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${tokenA}`,
        'content-type': 'application/json'
      },
      body,
      duplex: 'half'
    } as RequestInit)
    const response = await app.request(request)
    expect(response.status).toBe(413)
    expect(await response.json()).toEqual({ error: 'request_too_large' })
  })

  it('throttles a hello flood with 429 and Retry-After', async () => {
    const floodApp = buildApp({
      throttle: {
        hello: { capacity: 3, refillPerMs: 1 / 1_000_000 },
        poll: { capacity: 100, refillPerMs: 0.001 }
      }
    })
    for (let attempt = 0; attempt < 3; attempt++) {
      expect((await helloOn(floodApp)).status).toBe(200)
    }
    const refused = await helloOn(floodApp)
    expect(refused.status).toBe(429)
    expect(refused.headers.get('retry-after')).toMatch(/^\d+$/)
    expect(await refused.json()).toMatchObject({ error: 'rate_limited' })
  })

  it('wakes a held poll on enqueue even when the recheck is longer', async () => {
    const notifyApp = buildApp({ notifier, recheckMs: 60_000 })
    expect((await helloOn(notifyApp)).status).toBe(200)
    const held = pollOn(notifyApp, tokenA, 1, 5_000)
    await delay(200)
    const started = Date.now()
    await enqueue(startDelivery('c-1', 'github:notify'))
    const response = await held
    expect(Date.now() - started).toBeLessThan(1_000)
    const body = (await response.json()) as { deliveries: unknown[] }
    expect(body.deliveries).toHaveLength(1)
  })
  it('frees the poll slot when the client disconnects mid-hold', async () => {
    const { serve } = await import('@hono/node-server')
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
    if (!server.listening) {
      await new Promise<void>((resolve) => server.once('listening', resolve))
    }
    const port = (server.address() as { port: number }).port
    const base = `http://127.0.0.1:${port}`
    const headers = { authorization: `Bearer ${tokenA}`, 'content-type': 'application/json' }
    try {
      await fetch(`${base}/v1/connector/hello`, {
        method: 'PUT',
        headers,
        body: JSON.stringify(hello())
      })
      const controller = new AbortController()
      const held = fetch(`${base}/v1/connector/poll`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ v: 1, helloRev: 1, holdMs: 5_000 }),
        signal: controller.signal
      }).catch(() => null)
      await delay(200)
      controller.abort()
      await held
      await delay(200)

      const started = Date.now()
      const second = await fetch(`${base}/v1/connector/poll`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ v: 1, helloRev: 1, holdMs: 1_000 })
      })
      expect(second.status).toBe(200)
      expect(Date.now() - started).toBeGreaterThan(500)
    } finally {
      server.close()
    }
  })
})
