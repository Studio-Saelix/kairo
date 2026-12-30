import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ConnectorDeliverySchema } from '@orca-cloud/connector-contract'
import { enqueueDeliveryIn } from '../connector/connector-queue.js'
import { latestVersion, loadMigrations, migrate } from '../db/migrate.js'
import { createDatabase, type Database } from '../db/pool.js'
import { createLogger, type Logger } from '../logger.js'
import { runRetention } from '../maintenance/retention.js'
import { createApp } from '../server.js'
import { createGitHubWebhookRoutes } from './github-webhook-service.js'
import { createWebhookCounters, type WebhookCounters } from './webhook-counters.js'

const databaseUrl = process.env.TEST_DATABASE_URL
const SECRET = 'kairo-test-webhook-secret'
const OWNER_ID = '5001'
const MEMBER_ID = '5002'
const STRANGER_ID = '6001'
const INSTALLATION_ID = '42'
const REPO_ID = '9001'
const PR_ID = 70001
const SHA = 'a'.repeat(40)
// Deterministic receipt time so occurredAt clamping and expiry do not depend on the wall clock.
const TEST_NOW = Date.parse('2026-11-30T21:00:00Z')

const FIXTURES = {
  'pr-opened-owner.json': { event: 'pull_request', kind: 'pr_opened' },
  'pr-opened-stranger.json': { event: 'pull_request', kind: 'pr_opened' },
  'pr-synchronize.json': { event: 'pull_request', kind: 'pr_pushed' },
  'pr-ready.json': { event: 'pull_request', kind: 'pr_ready' },
  'pr-closed-merged.json': { event: 'pull_request', kind: 'pr_merged' },
  'pr-closed-unmerged.json': { event: 'pull_request', kind: 'pr_closed' },
  'review-changes-requested.json': { event: 'pull_request_review', kind: 'review' },
  'review-comment.json': { event: 'pull_request_review_comment', kind: 'review_comment' },
  'check-run-failure.json': { event: 'check_run', kind: 'ci_failed' },
  'check-suite-failure.json': { event: 'check_suite', kind: 'ci_failed' },
  'labeled.json': { event: 'pull_request', kind: 'labeled' },
  'issue-comment.json': { event: 'issue_comment', kind: 'comment' },
  'ping.json': { event: 'ping', kind: null }
} as const

type FixtureName = keyof typeof FIXTURES

const fixture = (name: FixtureName): string =>
  readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), 'utf8')

const sign = (raw: string): string =>
  `sha256=${createHmac('sha256', SECRET).update(raw).digest('hex')}`

type Rule = {
  id: string
  automationId: string
  botId: string
  source: 'github'
  event: string
  graceMinutes: number
  in?: string[]
  from?: string[]
  fromOwner?: true
}

const rule = (overrides: Partial<Rule> = {}): Rule => ({
  id: 't-1',
  automationId: 'a-1',
  botId: 'b-1',
  source: 'github',
  event: 'pr_opened',
  graceMinutes: 5,
  ...overrides
})

const hello = {
  v: 1,
  contract: 1,
  hostName: 'e2-host',
  platform: 'linux',
  runtime: 'desktop',
  orcaVersion: '1.0.0',
  promptKinds: [],
  features: ['trigger'],
  sources: ['github'],
  bots: [
    {
      id: 'b-1',
      name: 'Bot',
      agent: 'opencode',
      members: [],
      paused: false,
      sharedAppWorkspaces: [
        { source: 'github', workspaceId: INSTALLATION_ID, members: [MEMBER_ID] }
      ]
    }
  ]
}

describe.skipIf(!databaseUrl)('GitHub webhook ingest against PostgreSQL', () => {
  const schema = `kairo_webhook_test_${randomBytes(6).toString('hex')}`
  const logger: Logger = createLogger('error', () => {})
  let admin: Database
  let db: Database
  let app: ReturnType<typeof createApp>
  let accountId: string

  const buildApp = (
    overrides: {
      enqueue?: Parameters<typeof createGitHubWebhookRoutes>[0]['enqueue']
      appBot?: Parameters<typeof createGitHubWebhookRoutes>[0]['appBot']
      counters?: WebhookCounters
      logger?: Logger
      rateLimit?: Parameters<typeof createGitHubWebhookRoutes>[0]['rateLimit']
      maxConcurrentBodies?: number
      trustedProxyHops?: number
      rejectionLogIntervalMs?: number
    } = {}
  ): ReturnType<typeof createApp> =>
    createApp({
      version: 'test',
      db,
      expectedMigration: latestVersion(loadMigrations()),
      logger,
      ...(overrides.counters ? { webhookCounters: overrides.counters } : {}),
      webhooks: createGitHubWebhookRoutes({
        db,
        logger: overrides.logger ?? logger,
        secret: SECRET,
        ...(overrides.enqueue ? { enqueue: overrides.enqueue } : {}),
        ...(overrides.appBot ? { appBot: overrides.appBot } : {}),
        ...(overrides.counters ? { counters: overrides.counters } : {}),
        ...(overrides.rateLimit ? { rateLimit: overrides.rateLimit } : {}),
        ...(overrides.maxConcurrentBodies === undefined
          ? {}
          : { maxConcurrentBodies: overrides.maxConcurrentBodies }),
        ...(overrides.trustedProxyHops === undefined
          ? {}
          : { trustedProxyHops: overrides.trustedProxyHops }),
        ...(overrides.rejectionLogIntervalMs === undefined
          ? {}
          : { rejectionLogIntervalMs: overrides.rejectionLogIntervalMs }),
        now: () => TEST_NOW
      })
    })

  const postRaw = (
    raw: string,
    options: {
      event: string
      signature?: string | null
      deliveryId?: string
      target?: ReturnType<typeof createApp>
      headers?: Record<string, string>
    }
  ): Promise<Response> =>
    Promise.resolve(
      (options.target ?? app).request('/webhooks/github', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-github-event': options.event,
          'x-github-delivery': options.deliveryId ?? randomUUID(),
          ...(options.signature === null
            ? {}
            : { 'x-hub-signature-256': options.signature ?? sign(raw) }),
          ...options.headers
        },
        body: raw
      })
    )

  const postFixture = (
    name: FixtureName,
    options: {
      signature?: string | null
      deliveryId?: string
      target?: ReturnType<typeof createApp>
      headers?: Record<string, string>
      transform?: (payload: Record<string, unknown>) => Record<string, unknown>
    } = {}
  ): Promise<Response> => {
    const raw = fixture(name)
    const body = options.transform
      ? JSON.stringify(options.transform(JSON.parse(raw) as Record<string, unknown>))
      : raw
    return postRaw(body, { event: FIXTURES[name].event, ...options })
  }

  const postJson = (
    payload: unknown,
    options: { event: string; target?: ReturnType<typeof createApp> } = { event: 'pull_request' }
  ): Promise<Response> => postRaw(JSON.stringify(payload), options)

  const storeRule = async (
    entry: Rule,
    options: { machineId?: string; account?: string } = {}
  ): Promise<void> => {
    await db.query(
      `INSERT INTO host_triggers
         (account_id, machine_id, trigger_id, automation_id, source, event, rule)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [
        options.account ?? accountId,
        options.machineId ?? 'm-a',
        entry.id,
        entry.automationId,
        entry.source,
        entry.event,
        JSON.stringify(entry)
      ]
    )
  }

  const deliveries = async (): Promise<
    {
      machineId: string
      conversationKey: string
      dedupeKey: string
      payload: Record<string, unknown>
    }[]
  > => {
    const result = await db.query(
      `SELECT machine_id, conversation_key, dedupe_key, payload
         FROM deliveries
        ORDER BY machine_id, conversation_key, seq`
    )
    return result.rows.map((row) => ({
      machineId: String(row.machine_id),
      conversationKey: String(row.conversation_key),
      dedupeKey: String(row.dedupe_key),
      payload: row.payload as Record<string, unknown>
    }))
  }

  const eventOf = (payload: Record<string, unknown>): Record<string, unknown> =>
    payload.event as Record<string, unknown>

  const webhookRows = async (): Promise<number> => {
    const result = await db.query('SELECT count(*)::int AS count FROM webhook_deliveries')
    return Number(result.rows[0]?.count)
  }

  beforeAll(async () => {
    const url = new URL(databaseUrl as string)
    admin = createDatabase(url.href, logger)
    await admin.query(`CREATE SCHEMA ${schema}`)
    url.searchParams.set('options', `-c search_path=${schema},public`)
    db = createDatabase(url.href, logger)
    await migrate(db, loadMigrations())
    app = buildApp()
  }, 60_000)

  afterAll(async () => {
    await db?.close()
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await admin?.close()
  })

  beforeEach(async () => {
    await db.query(
      `TRUNCATE audit_events, deliveries, host_triggers, host_bots, connector_hosts,
                webhook_deliveries, github_installations, github_links, github_app_settings,
                machines, accounts RESTART IDENTITY CASCADE`
    )
    const inserted = await db.query(
      `INSERT INTO accounts (email, password_hash, totp_secret)
       VALUES ('e2@example.test', 'x', '\\x00')
       RETURNING id`
    )
    accountId = String(inserted.rows[0]?.id)
    await db.query(
      `INSERT INTO machines (account_id, machine_id) VALUES ($1, 'm-a'), ($1, 'm-a2')`,
      [accountId]
    )
    await db.query(
      `INSERT INTO github_links (account_id, github_user_id, login, name)
       VALUES ($1, $2, 'saelix-owner', 'Owner'), ($1, $3, 'saelix-member', 'Member')`,
      [accountId, OWNER_ID, MEMBER_ID]
    )
    await db.query(
      `INSERT INTO github_installations
         (installation_id, account_id, target_type, target_login, github_user_id,
          repository_selection, repositories)
       VALUES ($1, $2, 'User', 'saelix-owner', $3, 'selected', $4::jsonb)`,
      [INSTALLATION_ID, accountId, OWNER_ID, JSON.stringify([{ fullName: 'saelix/kairo' }])]
    )
    await db.query(
      `INSERT INTO github_app_settings (singleton, app_bot_user_id) VALUES (true, 50001)`
    )
    for (const machineId of ['m-a', 'm-a2']) {
      await db.query(
        `INSERT INTO connector_hosts (account_id, machine_id, hello_rev, hello_received_at, hello)
         VALUES ($1, $2, 1, now(), $3::jsonb)`,
        [accountId, machineId, JSON.stringify(hello)]
      )
    }
  })

  it('accepts a valid signature and refuses an invalid or absent one', async () => {
    await storeRule(rule())
    const valid = await postFixture('pr-opened-owner.json')
    expect(valid.status).toBe(204)
    expect(await deliveries()).toHaveLength(1)
    expect(await webhookRows()).toBe(1)

    await db.query('DELETE FROM deliveries')
    await db.query('DELETE FROM webhook_deliveries')
    const signature = sign(fixture('pr-opened-owner.json'))
    const invalid = await postFixture('pr-opened-owner.json', {
      signature: `${signature.slice(0, -1)}${signature.endsWith('0') ? '1' : '0'}`
    })
    expect(invalid.status).toBe(401)
    expect(await deliveries()).toHaveLength(0)
    expect(await webhookRows()).toBe(0)

    const absent = await postFixture('pr-opened-owner.json', { signature: null })
    expect(absent.status).toBe(401)
    expect(await deliveries()).toHaveLength(0)

    const counters = createWebhookCounters()
    const instrumented = buildApp({ counters })
    const bad = await postFixture('pr-opened-owner.json', {
      signature: `sha256=${'0'.repeat(64)}`,
      target: instrumented
    })
    expect(bad.status).toBe(401)
    expect(counters.snapshot()).toMatchObject({ invalid_signature: 1 })
  })

  it('rejects a body over 5 MB with 413', async () => {
    const payload = JSON.parse(fixture('pr-opened-owner.json')) as Record<string, unknown>
    const oversized = JSON.stringify({ ...payload, padding: 'x'.repeat(5 * 1024 * 1024) })
    const response = await postRaw(oversized, { event: 'pull_request' })
    expect(response.status).toBe(413)
    expect(await deliveries()).toHaveLength(0)
    expect(await webhookRows()).toBe(0)
  })

  it('answers ping with 204 and writes nothing', async () => {
    const response = await postFixture('ping.json')
    expect(response.status).toBe(204)
    expect(await deliveries()).toHaveLength(0)
    expect(await webhookRows()).toBe(0)
  })

  it('enqueues once for a repeated body, even under a fresh delivery id', async () => {
    await storeRule(rule())
    const deliveryId = randomUUID()
    expect((await postFixture('pr-opened-owner.json', { deliveryId })).status).toBe(204)
    expect((await postFixture('pr-opened-owner.json', { deliveryId })).status).toBe(204)
    expect((await postFixture('pr-opened-owner.json', { deliveryId: randomUUID() })).status).toBe(
      204
    )

    expect(await deliveries()).toHaveLength(1)
    expect(await webhookRows()).toBe(1)
    const row = await db.query('SELECT delivery_id, outcome FROM webhook_deliveries')
    expect(row.rows[0]).toMatchObject({ delivery_id: deliveryId, outcome: 'enqueued' })
  })

  it('answers 204 with no row for an unknown or suspended installation', async () => {
    await storeRule(rule())
    const counters = createWebhookCounters()
    const instrumented = buildApp({ counters })
    const unknown = await postFixture('pr-opened-owner.json', {
      target: instrumented,
      transform: (payload) => ({ ...payload, installation: { id: 999 } })
    })
    expect(unknown.status).toBe(204)
    expect(counters.snapshot()).toMatchObject({ unknown_installation: 1 })
    expect(await deliveries()).toHaveLength(0)
    expect(await webhookRows()).toBe(0)

    await db.query(
      'UPDATE github_installations SET suspended_at = now() WHERE installation_id = $1',
      [INSTALLATION_ID]
    )
    const suspended = await postFixture('pr-opened-owner.json')
    expect(suspended.status).toBe(204)
    expect(await deliveries()).toHaveLength(0)
    expect(await webhookRows()).toBe(0)
  })

  it('drops a stranger from a catch-all rule and lets a rule that names them through', async () => {
    await storeRule(rule())
    expect((await postFixture('pr-opened-stranger.json')).status).toBe(204)
    expect(await deliveries()).toHaveLength(0)

    await db.query('DELETE FROM host_triggers')
    await db.query('DELETE FROM webhook_deliveries')
    await storeRule(rule({ id: 't-stranger', from: [STRANGER_ID] }))
    expect((await postFixture('pr-opened-stranger.json')).status).toBe(204)
    const rows = await deliveries()
    expect(rows).toHaveLength(1)
    expect(eventOf(rows[0]?.payload ?? {})).toMatchObject({
      actorId: STRANGER_ID,
      key: `${PR_ID}:opened:${SHA}`
    })
    expect(eventOf(rows[0]?.payload ?? {})).not.toHaveProperty('fromOwner')
  })

  it('lets a listed member through a catch-all rule', async () => {
    await storeRule(rule())
    const member = await postFixture('pr-opened-owner.json', {
      transform: (payload) => ({
        ...payload,
        sender: { id: Number(MEMBER_ID), login: 'saelix-member' }
      })
    })
    expect(member.status).toBe(204)
    const rows = await deliveries()
    expect(rows).toHaveLength(1)
    expect(eventOf(rows[0]?.payload ?? {}).actorId).toBe(MEMBER_ID)
    expect(eventOf(rows[0]?.payload ?? {})).not.toHaveProperty('fromOwner')
  })

  it('delivers an owner event to a fromOwner rule with the mapped key and fromOwner', async () => {
    await storeRule(rule({ fromOwner: true }))
    expect((await postFixture('pr-opened-owner.json')).status).toBe(204)
    const rows = await deliveries()
    expect(rows).toHaveLength(1)
    const event = eventOf(rows[0]?.payload ?? {})
    expect(event).toMatchObject({
      key: `${PR_ID}:opened:${SHA}`,
      actorId: OWNER_ID,
      fromOwner: true,
      subject: 'saelix/kairo#7',
      actor: 'saelix-owner',
      place: 'saelix/kairo',
      url: 'https://github.com/saelix/kairo/pull/7'
    })
    expect(event.occurredAt).toBe(Date.parse('2026-11-30T10:00:00Z'))
  })

  it('folds check_run and check_suite failures on one head sha into one delivery per rule', async () => {
    await storeRule(rule({ id: 't-1', automationId: 'a-1', event: 'ci_failed' }))
    await storeRule(rule({ id: 't-2', automationId: 'a-2', event: 'ci_failed' }), {
      machineId: 'm-a'
    })
    expect((await postFixture('check-run-failure.json')).status).toBe(204)
    expect((await postFixture('check-suite-failure.json')).status).toBe(204)

    const rows = await deliveries()
    expect(rows).toHaveLength(2)
    expect(rows.map((row) => eventOf(row.payload).key)).toEqual([
      `${REPO_ID}:completed:${SHA}`,
      `${REPO_ID}:completed:${SHA}`
    ])
    expect(rows.map((row) => eventOf(row.payload).subject)).toEqual([
      `saelix/kairo@${SHA}`,
      `saelix/kairo@${SHA}`
    ])
    expect(await webhookRows()).toBe(1)
  })

  it('enqueues one delivery per host that listed a rule for the same automation', async () => {
    await storeRule(rule({ id: 't-1' }), { machineId: 'm-a' })
    await storeRule(rule({ id: 't-2' }), { machineId: 'm-a2' })
    expect((await postFixture('pr-opened-owner.json')).status).toBe(204)
    const rows = await deliveries()
    expect(rows).toHaveLength(2)
    expect(rows.map((row) => row.machineId)).toEqual(['m-a', 'm-a2'])
    expect(rows.map((row) => row.conversationKey)).toEqual([
      'github:saelix/kairo#7',
      'github:saelix/kairo#7'
    ])
    expect(rows.map((row) => row.payload.automationId)).toEqual(['a-1', 'a-1'])
  })

  it('does not deliver when the rule names another repository', async () => {
    await storeRule(rule({ in: [`github:${INSTALLATION_ID}:9999`] }))
    expect((await postFixture('pr-opened-owner.json')).status).toBe(204)
    expect(await deliveries()).toHaveLength(0)

    await db.query('DELETE FROM host_triggers')
    await storeRule(rule({ in: ['other/repo'] }))
    expect((await postFixture('pr-opened-owner.json')).status).toBe(204)
    expect(await deliveries()).toHaveLength(0)
  })

  it('stores a delivery that parses under the contract schema with the required trigger fields', async () => {
    await storeRule(rule({ fromOwner: true }))
    await postFixture('pr-opened-owner.json')
    const stored = await db.query(
      `SELECT id, seq, expires_at, payload FROM deliveries ORDER BY seq LIMIT 1`
    )
    const row = stored.rows[0] as Record<string, unknown>
    const payload = row.payload as Record<string, unknown>
    const candidate = {
      ...payload,
      deliveryId: String(row.id),
      seq: Number(row.seq),
      expiresAt: new Date(String(row.expires_at)).getTime(),
      conversation: payload.conversation
    }
    const parsed = ConnectorDeliverySchema.safeParse(candidate)
    expect(parsed.success).toBe(true)
    expect(candidate).toMatchObject({
      kind: 'trigger',
      automationId: 'a-1',
      triggerId: 't-1',
      botId: 'b-1',
      conversation: { source: 'github', externalId: 'saelix/kairo#7' }
    })
    const event = eventOf(payload)
    expect(Object.keys(event).sort()).toEqual([
      'actor',
      'actorId',
      'fromOwner',
      'key',
      'occurredAt',
      'place',
      'pr',
      'subject',
      'text',
      'url'
    ])
    expect(event.pr).toEqual({
      repoId: REPO_ID,
      number: 7,
      headRef: 'feat/webhooks',
      headSha: SHA,
      headRepoId: REPO_ID
    })
  })

  it('rolls the webhook row back when the queue fails and answers 503', async () => {
    await storeRule(rule())
    const failing = buildApp({
      enqueue: async () => {
        throw new Error('queue unavailable')
      }
    })
    const response = await postFixture('pr-opened-owner.json', { target: failing })
    expect(response.status).toBe(503)
    expect(await deliveries()).toHaveLength(0)
    expect(await webhookRows()).toBe(0)
  })

  it('maps every fixture to the event kind the table names', async () => {
    for (const [name, entry] of Object.entries(FIXTURES) as [
      FixtureName,
      { event: string; kind: string | null }
    ][]) {
      if (entry.kind === null) {
        continue
      }
      await db.query('DELETE FROM deliveries')
      await db.query('DELETE FROM webhook_deliveries')
      await db.query('DELETE FROM host_triggers')
      await storeRule(
        rule({
          event: entry.kind,
          ...(name === 'pr-opened-stranger.json' ? { from: [STRANGER_ID] } : {})
        })
      )
      const response = await postFixture(name)
      expect(response.status, name).toBe(204)
      // The rule only matches when the payload normalized to this kind.
      const rows = await deliveries()
      expect(rows, name).toHaveLength(1)
      expect(rows[0]?.payload.triggerId, name).toBe('t-1')
    }
  })

  it('updates known installations from lifecycle events and never delivers them', async () => {
    const lifecycle = (event: string, payload: unknown): Promise<Response> =>
      postJson(payload, { event })

    expect(
      (
        await lifecycle('installation', {
          action: 'suspend',
          installation: { id: 42 }
        })
      ).status
    ).toBe(204)
    let row = await db.query('SELECT suspended_at FROM github_installations')
    expect(row.rows[0]?.suspended_at).not.toBeNull()

    expect(
      (
        await lifecycle('installation', {
          action: 'unsuspend',
          installation: { id: 42 }
        })
      ).status
    ).toBe(204)
    row = await db.query('SELECT suspended_at FROM github_installations')
    expect(row.rows[0]?.suspended_at).toBeNull()

    expect(
      (
        await lifecycle('installation_repositories', {
          action: 'added',
          installation: { id: 42 },
          repository_selection: 'selected',
          repositories_added: [{ id: 9002, full_name: 'saelix/other' }]
        })
      ).status
    ).toBe(204)
    row = await db.query('SELECT repositories FROM github_installations')
    expect(row.rows[0]?.repositories).toEqual([
      { fullName: 'saelix/kairo' },
      { fullName: 'saelix/other' }
    ])

    expect(
      (
        await lifecycle('installation_repositories', {
          action: 'removed',
          installation: { id: 42 },
          repository_selection: 'selected',
          repositories_removed: [{ id: 9001, full_name: 'saelix/kairo' }]
        })
      ).status
    ).toBe(204)
    row = await db.query('SELECT repositories FROM github_installations')
    expect(row.rows[0]?.repositories).toEqual([{ fullName: 'saelix/other' }])

    expect(
      (
        await lifecycle('installation', {
          action: 'created',
          installation: { id: 77, account: { login: 'unknown', type: 'User' } }
        })
      ).status
    ).toBe(204)
    const unknown = await db.query('SELECT count(*)::int AS count FROM github_installations')
    expect(Number(unknown.rows[0]?.count)).toBe(1)

    expect(
      (
        await lifecycle('installation', {
          action: 'deleted',
          installation: { id: 42 }
        })
      ).status
    ).toBe(204)
    const deleted = await db.query('SELECT count(*)::int AS count FROM github_installations')
    expect(Number(deleted.rows[0]?.count)).toBe(0)
    expect(await deliveries()).toHaveLength(0)
    // Lifecycle deliveries are recorded for signed-content replay protection, even when unknown.
    expect(await webhookRows()).toBe(6)
  })

  it('dedupes lifecycle bodies and never clears a suspension on created', async () => {
    const created = {
      action: 'created',
      installation: {
        id: 42,
        account: { login: 'saelix-owner', type: 'User' },
        repository_selection: 'selected'
      },
      repositories: [{ id: 9001, full_name: 'saelix/kairo' }]
    }
    expect((await postJson(created, { event: 'installation' })).status).toBe(204)
    expect(
      (await postJson({ action: 'suspend', installation: { id: 42 } }, { event: 'installation' }))
        .status
    ).toBe(204)

    // A captured created replayed after the suspension must not resurrect the installation.
    expect((await postJson(created, { event: 'installation' })).status).toBe(204)
    let row = await db.query(
      'SELECT suspended_at FROM github_installations WHERE installation_id = $1',
      [INSTALLATION_ID]
    )
    expect(row.rows[0]?.suspended_at).not.toBeNull()

    // Even a distinct created body leaves the suspension alone; only unsuspend clears it.
    const recreated = {
      ...created,
      installation: { ...created.installation, repository_selection: 'all' }
    }
    expect((await postJson(recreated, { event: 'installation' })).status).toBe(204)
    row = await db.query(
      'SELECT suspended_at FROM github_installations WHERE installation_id = $1',
      [INSTALLATION_ID]
    )
    expect(row.rows[0]?.suspended_at).not.toBeNull()

    // The same signed body twice is one row.
    expect((await postJson(recreated, { event: 'installation' })).status).toBe(204)
    const rows = await db.query(
      `SELECT count(*)::int AS count FROM webhook_deliveries
        WHERE content_key LIKE 'installation.42:created:%'`
    )
    expect(Number(rows.rows[0]?.count)).toBe(2)
  })

  it('applies a later suspend/unsuspend and collapses only a replay of the same signed state', async () => {
    const at = (minute: number): string => new Date(TEST_NOW + minute * 60_000).toISOString()
    const suspend = (minute: number) => ({
      action: 'suspend',
      installation: { id: 42, suspended_at: at(minute), updated_at: at(minute) }
    })
    const unsuspend = (minute: number) => ({
      action: 'unsuspend',
      installation: { id: 42, suspended_at: null, updated_at: at(minute) }
    })

    const firstSuspend = suspend(1)
    expect((await postJson(firstSuspend, { event: 'installation' })).status).toBe(204)
    expect(
      (await db.query('SELECT suspended_at FROM github_installations')).rows[0]?.suspended_at
    ).not.toBeNull()

    expect((await postJson(unsuspend(2), { event: 'installation' })).status).toBe(204)
    expect(
      (await db.query('SELECT suspended_at FROM github_installations')).rows[0]?.suspended_at
    ).toBeNull()

    // The second suspension is a distinct signed state, not a duplicate of the first.
    expect((await postJson(suspend(3), { event: 'installation' })).status).toBe(204)
    expect(
      (await db.query('SELECT suspended_at FROM github_installations')).rows[0]?.suspended_at
    ).not.toBeNull()

    // Replaying either captured body collapses and must not flip the current state.
    expect((await postJson(firstSuspend, { event: 'installation' })).status).toBe(204)
    expect((await postJson(unsuspend(2), { event: 'installation' })).status).toBe(204)
    expect(
      (await db.query('SELECT suspended_at FROM github_installations')).rows[0]?.suspended_at
    ).not.toBeNull()

    // An older transition that arrives late is ignored; the signed timestamp orders them.
    expect((await postJson(unsuspend(0), { event: 'installation' })).status).toBe(204)
    expect(
      (await db.query('SELECT suspended_at FROM github_installations')).rows[0]?.suspended_at
    ).not.toBeNull()
  })

  it('applies remove/add/remove for the same repository and collapses replays', async () => {
    const at = (minute: number): string => new Date(TEST_NOW + minute * 60_000).toISOString()
    const lifecycle = (action: 'added' | 'removed', minute: number) =>
      postJson(
        {
          action,
          installation: { id: 42, updated_at: at(minute) },
          repository_selection: 'selected',
          ...(action === 'added'
            ? { repositories_added: [{ id: 9001, full_name: 'saelix/kairo' }] }
            : { repositories_removed: [{ id: 9001, full_name: 'saelix/kairo' }] })
        },
        { event: 'installation_repositories' }
      )
    const repositories = async (): Promise<unknown> =>
      (await db.query('SELECT repositories FROM github_installations')).rows[0]?.repositories

    expect((await lifecycle('removed', 1)).status).toBe(204)
    expect(await repositories()).toEqual([])
    expect((await lifecycle('added', 2)).status).toBe(204)
    expect(await repositories()).toEqual([{ fullName: 'saelix/kairo' }])
    expect((await lifecycle('removed', 3)).status).toBe(204)
    expect(await repositories()).toEqual([])

    // Replaying the first removal or the add must not change the later signed state.
    expect((await lifecycle('removed', 1)).status).toBe(204)
    expect((await lifecycle('added', 2)).status).toBe(204)
    expect(await repositories()).toEqual([])
  })

  it('removes bindings once and a replayed deleted body cannot unlink a re-bound installation', async () => {
    const deleted = {
      action: 'deleted',
      installation: { id: 42, account: { login: 'saelix-owner', type: 'User' } }
    }
    expect((await postJson(deleted, { event: 'installation' })).status).toBe(204)
    expect(
      Number(
        (await db.query('SELECT count(*)::int AS count FROM github_installations')).rows[0]?.count
      )
    ).toBe(0)

    // The same body twice changes nothing beyond the first apply.
    expect((await postJson(deleted, { event: 'installation' })).status).toBe(204)
    expect(
      Number(
        (await db.query('SELECT count(*)::int AS count FROM github_installations')).rows[0]?.count
      )
    ).toBe(0)

    // Re-bind, then replay the captured deletion: the signed-content row stops the unlink.
    await db.query(
      `INSERT INTO github_installations
         (installation_id, account_id, target_type, target_login, github_user_id,
          repository_selection, repositories)
       VALUES ($1, $2, 'User', 'saelix-owner', $3, 'selected', $4::jsonb)`,
      [INSTALLATION_ID, accountId, OWNER_ID, JSON.stringify([{ fullName: 'saelix/kairo' }])]
    )
    expect((await postJson(deleted, { event: 'installation' })).status).toBe(204)
    expect(
      Number(
        (await db.query('SELECT count(*)::int AS count FROM github_installations')).rows[0]?.count
      )
    ).toBe(1)
    const rows = await db.query(
      `SELECT count(*)::int AS count FROM webhook_deliveries
        WHERE content_key LIKE 'installation.42:deleted:%'`
    )
    expect(Number(rows.rows[0]?.count)).toBe(1)
  })

  it('gates a rule on its own bot members, never a union across bots', async () => {
    const twoBots = {
      ...hello,
      bots: [
        {
          ...hello.bots[0],
          id: 'b-1',
          sharedAppWorkspaces: [{ source: 'github', workspaceId: INSTALLATION_ID, members: [] }]
        },
        {
          ...hello.bots[0],
          id: 'b-2',
          sharedAppWorkspaces: [
            { source: 'github', workspaceId: INSTALLATION_ID, members: [MEMBER_ID] }
          ]
        }
      ]
    }
    await db.query('UPDATE connector_hosts SET hello = $1::jsonb', [JSON.stringify(twoBots)])
    const asMember = (payload: Record<string, unknown>): Record<string, unknown> => ({
      ...payload,
      sender: { id: Number(MEMBER_ID), login: 'saelix-member' }
    })

    await storeRule(rule({ botId: 'b-1' }))
    expect((await postFixture('pr-opened-owner.json', { transform: asMember })).status).toBe(204)
    expect(await deliveries()).toHaveLength(0)

    await db.query('DELETE FROM host_triggers')
    await db.query('DELETE FROM webhook_deliveries')
    await storeRule(rule({ botId: 'b-2' }))
    expect((await postFixture('pr-opened-owner.json', { transform: asMember })).status).toBe(204)
    const rows = await deliveries()
    expect(rows).toHaveLength(1)
    expect(eventOf(rows[0]?.payload ?? {}).actorId).toBe(MEMBER_ID)
  })

  it('keys labeled deliveries by label so two labels on one sha both run', async () => {
    await storeRule(rule({ event: 'labeled' }))
    const label = (name: string) => (payload: Record<string, unknown>) => ({
      ...payload,
      label: { name }
    })
    expect((await postFixture('labeled.json', { transform: label('bug') })).status).toBe(204)
    expect((await postFixture('labeled.json', { transform: label('p1') })).status).toBe(204)

    const rows = await deliveries()
    expect(rows).toHaveLength(2)
    expect(rows.map((row) => eventOf(row.payload).label)).toEqual(['bug', 'p1'])
    expect(rows.map((row) => eventOf(row.payload).key)).toEqual([
      `70001:labeled:bug:${SHA}`,
      `70001:labeled:p1:${SHA}`
    ])

    // Repeating one label on the same sha is the same signed content.
    expect((await postFixture('labeled.json', { transform: label('bug') })).status).toBe(204)
    expect(await deliveries()).toHaveLength(2)
    expect(await webhookRows()).toBe(2)
  })

  it('delivers ci_failed from the ghost sender and follows the check PR', async () => {
    await storeRule(rule({ event: 'ci_failed' }))
    const ghost = (payload: Record<string, unknown>): Record<string, unknown> => ({
      ...payload,
      sender: { id: 10137, login: 'ghost' }
    })
    const withPr = (payload: Record<string, unknown>): Record<string, unknown> => {
      const check = payload.check_run as Record<string, unknown>
      return ghost({ ...payload, check_run: { ...check, pull_requests: [{ number: 7 }] } })
    }
    expect((await postFixture('check-run-failure.json', { transform: withPr })).status).toBe(204)
    let rows = await deliveries()
    expect(rows).toHaveLength(1)
    expect(rows[0]?.conversationKey).toBe('github:saelix/kairo#7')
    expect(eventOf(rows[0]?.payload ?? {})).toMatchObject({
      subject: 'saelix/kairo#7',
      actorId: '10137'
    })

    await db.query('DELETE FROM deliveries')
    await db.query('DELETE FROM webhook_deliveries')
    expect((await postFixture('check-run-failure.json', { transform: ghost })).status).toBe(204)
    rows = await deliveries()
    expect(rows).toHaveLength(1)
    expect(rows[0]?.conversationKey).toBe(`github:saelix/kairo@${SHA}`)
    expect(eventOf(rows[0]?.payload ?? {}).subject).toBe(`saelix/kairo@${SHA}`)
  })

  it('delivers a ghost check_suite with the sha conversation', async () => {
    await storeRule(rule({ event: 'ci_failed' }))
    const response = await postFixture('check-suite-failure.json', {
      transform: (payload) => ({ ...payload, sender: { id: 10137, login: 'ghost' } })
    })
    expect(response.status).toBe(204)
    const rows = await deliveries()
    expect(rows).toHaveLength(1)
    expect(rows[0]?.conversationKey).toBe(`github:saelix/kairo@${SHA}`)
  })

  it('still routes an event for a repo removed from the installation repository list', async () => {
    await storeRule(rule())
    await db.query(
      'UPDATE github_installations SET repositories = $2::jsonb WHERE installation_id = $1',
      [INSTALLATION_ID, JSON.stringify([])]
    )
    // Known gap: the ingest does not consult the repository list yet.
    expect((await postFixture('pr-opened-owner.json')).status).toBe(204)
    expect(await deliveries()).toHaveLength(1)
  })

  it('drops a check for an installation it no longer knows', async () => {
    await storeRule(rule({ event: 'ci_failed' }))
    await db.query('DELETE FROM github_installations')
    const response = await postFixture('check-run-failure.json', {
      transform: (payload) => ({ ...payload, sender: { id: 10137, login: 'ghost' } })
    })
    expect(response.status).toBe(204)
    expect(await deliveries()).toHaveLength(0)
    expect(await webhookRows()).toBe(0)
  })

  it('resolves the App bot id in the ingest path and answers 503 when it cannot', async () => {
    await storeRule(rule())
    await db.query('DELETE FROM github_app_settings')
    let resolves = 0
    const resolving = buildApp({
      appBot: {
        async resolve() {
          resolves += 1
          await db.query(
            `INSERT INTO github_app_settings (singleton, app_bot_user_id) VALUES (true, 50001)`
          )
          return '50001'
        }
      }
    })
    expect((await postFixture('pr-opened-owner.json', { target: resolving })).status).toBe(204)
    expect(resolves).toBe(1)
    expect(await deliveries()).toHaveLength(1)
    expect(await webhookRows()).toBe(1)

    await db.query('DELETE FROM deliveries')
    await db.query('DELETE FROM webhook_deliveries')
    const failing = buildApp({ appBot: { resolve: async () => null } })
    const response = await postFixture('pr-opened-owner.json', { target: failing })
    expect(response.status).toBe(503)
    expect(await deliveries()).toHaveLength(0)
    expect(await webhookRows()).toBe(0)
  })

  it('skips a full host and still delivers to a healthy one', async () => {
    await storeRule(rule({ id: 't-1' }), { machineId: 'm-a' })
    await storeRule(rule({ id: 't-2' }), { machineId: 'm-a2' })
    const oneFull = buildApp({
      enqueue: async (tx, input) =>
        input.machineId === 'm-a'
          ? { kind: 'full', queued: 1_000, bytes: 1 }
          : enqueueDeliveryIn(tx, input)
    })
    const response = await postFixture('pr-opened-owner.json', { target: oneFull })
    expect(response.status).toBe(204)
    const rows = await deliveries()
    expect(rows.map((row) => row.machineId)).toEqual(['m-a2'])
    const audit = await db.query(
      `SELECT machine_id, detail FROM audit_events WHERE kind = 'github_trigger_skipped'`
    )
    expect(audit.rows[0]).toMatchObject({
      machine_id: 'm-a',
      detail: { reason: 'queue_full' }
    })
  })

  it('answers 503 and rolls back when no host accepts the event', async () => {
    await storeRule(rule({ id: 't-1' }), { machineId: 'm-a' })
    await storeRule(rule({ id: 't-2' }), { machineId: 'm-a2' })
    const allFull = buildApp({
      enqueue: async () => ({ kind: 'full', queued: 1_000, bytes: 1 })
    })
    const response = await postFixture('pr-opened-owner.json', { target: allFull })
    expect(response.status).toBe(503)
    expect(await deliveries()).toHaveLength(0)
    expect(await webhookRows()).toBe(0)
  })

  it('never marks a non-pr_opened event fromOwner', async () => {
    await storeRule(rule({ event: 'review', fromOwner: true }))
    expect((await postFixture('review-changes-requested.json')).status).toBe(204)
    const rows = await deliveries()
    expect(rows).toHaveLength(1)
    expect(eventOf(rows[0]?.payload ?? {})).not.toHaveProperty('fromOwner')
  })

  it('counts unsigned rejections without an audit row or a log line per attempt', async () => {
    const lines: string[] = []
    const routeLogger = createLogger('info', (line) => lines.push(line))
    const counters = createWebhookCounters()
    const instrumented = buildApp({
      counters,
      logger: routeLogger,
      trustedProxyHops: 1,
      rejectionLogIntervalMs: 60_000
    })
    const attempts = 25
    const responses: Response[] = []
    for (let index = 0; index < attempts; index += 1) {
      responses.push(
        await postFixture('pr-opened-owner.json', {
          signature: `sha256=${'0'.repeat(64)}`,
          target: instrumented,
          headers: { 'x-forwarded-for': '203.0.113.77' }
        })
      )
    }
    expect(responses.every((response) => response.status === 401)).toBe(true)
    expect(counters.snapshot()).toMatchObject({ invalid_signature: attempts })
    const audit = await db.query(
      `SELECT count(*)::int AS count FROM audit_events WHERE kind = 'github_webhook_rejected'`
    )
    expect(Number(audit.rows[0]?.count)).toBe(0)
    expect(
      lines.filter((line) => line.includes('github webhook rejected')).length
    ).toBeLessThanOrEqual(1)
  })

  it('rate-limits one address while a valid delivery from another still lands', async () => {
    const counters = createWebhookCounters()
    const instrumented = buildApp({
      counters,
      trustedProxyHops: 1,
      rateLimit: { capacity: 4, refillPerMs: 1 / 60_000 },
      maxConcurrentBodies: 16
    })
    const flood = await Promise.all(
      Array.from({ length: 10 }, () =>
        postFixture('pr-opened-owner.json', {
          signature: `sha256=${'0'.repeat(64)}`,
          target: instrumented,
          headers: { 'x-forwarded-for': '203.0.113.10' }
        })
      )
    )
    expect(flood.filter((response) => response.status === 429).length).toBeGreaterThan(0)
    expect(counters.snapshot().rate_limited).toBeGreaterThan(0)

    await storeRule(rule())
    const valid = await postFixture('pr-opened-owner.json', {
      target: instrumented,
      headers: { 'x-forwarded-for': '198.51.100.20' }
    })
    expect(valid.status).toBe(204)
    expect(await deliveries()).toHaveLength(1)
    const status = await instrumented.request('/status', { headers: { host: 'app:8080' } })
    expect(status.status).toBe(200)
    expect(await status.json()).toMatchObject({
      webhooks: { accepted: 1, lastAcceptedAt: expect.any(String) },
      queue: { queued: 1 }
    })
  })

  it('cleans the unsigned event header before it reaches the audit row', async () => {
    const response = await postRaw('{', { event: 'pull\u007f_request' })
    expect(response.status).toBe(400)
    const audit = await db.query(
      `SELECT detail FROM audit_events WHERE kind = 'github_webhook_rejected'`
    )
    expect(audit.rows).toHaveLength(1)
    expect(audit.rows[0]?.detail).toEqual({ event: 'pull _request', reason: 'invalid_payload' })
  })

  it('refuses a chunked body over the cap', async () => {
    const payload = JSON.parse(fixture('pr-opened-owner.json')) as Record<string, unknown>
    const oversized = JSON.stringify({ ...payload, padding: 'x'.repeat(5 * 1024 * 1024) })
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(oversized))
        controller.close()
      }
    })
    const response = await app.request('/webhooks/github', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'pull_request',
        'x-github-delivery': randomUUID(),
        'x-hub-signature-256': sign(oversized),
        'transfer-encoding': 'chunked'
      },
      body,
      duplex: 'half'
    } as RequestInit)
    expect(response.status).toBe(413)
    expect(await webhookRows()).toBe(0)
  })

  it('prunes webhook deliveries older than 30 days', async () => {
    await db.query(
      `INSERT INTO webhook_deliveries (provider, content_key, outcome, received_at)
       VALUES ('github', 'old', 'ignored', now() - interval '31 days'),
              ('github', 'fresh', 'ignored', now())`
    )
    const counts = await runRetention(db)
    expect(counts.webhookDeliveries).toBe(1)
    expect(await webhookRows()).toBe(1)
  })
})
