import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { latestVersion, loadMigrations, migrate } from '../db/migrate.js'
import { createDatabase, type Database, type Queryable } from '../db/pool.js'
import { createLogger } from '../logger.js'
import { createApp } from '../server.js'
import { createGitHubWebhookRoutes } from '../webhooks/github-webhook-service.js'
import { createWebhookCounters } from '../webhooks/webhook-counters.js'

const databaseUrl = process.env.TEST_DATABASE_URL
const logger = createLogger('error', () => {})
const migrations = loadMigrations()
const version = latestVersion(migrations)
const internal = { headers: { host: 'app:8080' } }

describe.skipIf(!databaseUrl)('monitoring against PostgreSQL', () => {
  const schema = `kairo_cloud_monitor_${randomBytes(6).toString('hex')}`
  let admin: Database
  let db: Database

  beforeAll(async () => {
    const url = new URL(databaseUrl as string)
    admin = createDatabase(url.href, logger)
    await admin.query(`CREATE SCHEMA ${schema}`)
    url.searchParams.set('options', `-c search_path=${schema},public`)
    db = createDatabase(url.href, logger)
    await migrate(db, migrations)
  })

  afterAll(async () => {
    await db?.close()
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await admin?.close()
  })

  function app(queryable: Queryable, expectedMigration = version) {
    return createApp({ version: 'test', db: queryable, expectedMigration, logger })
  }

  it('reports empty aggregates and an unready schema without disclosing the reason', async () => {
    const response = await app(db).request('/status', internal)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      ready: true,
      migrationVersion: version,
      queue: {
        queued: 0,
        received: 0,
        done: 0,
        expired: 0,
        oldestQueuedSeconds: null,
        blockedConversations: 0
      },
      hosts: { total: 0, polling: 0, newestHelloSeconds: null, oldestPollSeconds: null },
      artifacts: { count: 0, bytes: 0 },
      webhooks: { accepted: 0, lastAcceptedAt: null, rejectedLastHour: 0 },
      version: 'test'
    })
    const youngerSchema = app(db, version + 1)
    const unready = await youngerSchema.request('/status', internal)
    expect(unready.status).toBe(503)
    const problem = await unready.json()
    expect(problem).toMatchObject({
      ready: false,
      migrationVersion: version,
      queue: null,
      hosts: null,
      artifacts: null
    })
    expect(problem).not.toHaveProperty('reason')
    expect(await (await youngerSchema.request('/metrics', internal)).text()).toMatch(
      /^kairo_ready 0$/m
    )
    const responseWithPublicHost = await app(db).request('/status', {
      headers: { host: 'example.test' }
    })
    expect(responseWithPublicHost.status).toBe(404)
    const proxied = await app(db).request('/metrics', {
      headers: { ...internal.headers, 'x-forwarded-host': 'example.test' }
    })
    expect(proxied.status).toBe(404)
  })

  it('uses queue lease order and aggregates only eligible host polls', async () => {
    await db.withTransaction(async (tx) => {
      await tx.query(`
        INSERT INTO accounts (email, password_hash, totp_secret, disabled_at)
        VALUES ('owner@example.test', 'x', '\\x00', NULL), ('disabled@example.test', 'x', '\\x00', now());
        INSERT INTO machines (account_id, machine_id, revoked_at)
        SELECT a.id, m.name, CASE WHEN m.name = 'revoked' THEN now() END
          FROM accounts a CROSS JOIN (VALUES ('recent'), ('boundary'), ('new'), ('revoked')) AS m(name)
          WHERE a.disabled_at IS NULL OR m.name = 'recent';
        INSERT INTO connector_hosts (account_id, machine_id, hello_rev, hello_received_at, hello, last_poll_at)
        SELECT account_id, machine_id, 1,
               now() - CASE WHEN machine_id = 'new' THEN interval '2 seconds' ELSE interval '1 minute' END,
               '{}', CASE WHEN revoked_at IS NOT NULL OR a.disabled_at IS NOT NULL THEN now() - interval '2 days'
                          WHEN machine_id = 'recent' THEN now() - interval '299 seconds'
                          WHEN machine_id = 'boundary' THEN now() - interval '5 minutes' END
          FROM machines m JOIN accounts a ON a.id = m.account_id;
        INSERT INTO deliveries (account_id, machine_id, conversation_key, seq, kind, dedupe_key,
                                payload, state, created_at, lease_until, expires_at, settled_at)
        SELECT m.account_id, m.machine_id, d.conversation, d.seq, 'event', d.conversation || d.seq,
               '{}', d.state, now() - d.age * interval '1 second', now() + d.lease * interval '1 millisecond',
               now() + d.expires * interval '1 second', CASE WHEN d.state IN ('done', 'expired') THEN now() END
          FROM machines m JOIN accounts a ON a.id = m.account_id
          CROSS JOIN (VALUES
            ('recent', 'same_key', 1, 'queued', 901, 0, 600),
            ('recent', 'same_key', 2, 'queued', 120, NULL, 600),
            ('recent', 'same_key', 3, 'queued', 119, NULL, 600),
            ('boundary', 'same_key', 1, 'queued', 120, 100, 600),
            ('boundary', 'same_key', 2, 'queued', 119, NULL, 600),
            ('recent', 'expired_head', 1, 'queued', 600, NULL, -600),
            ('recent', 'expired_head', 2, 'queued', 120, NULL, 600),
            ('recent', 'released', 1, 'received', 1200, NULL, 600),
            ('recent', 'released', 2, 'queued', 120, NULL, 600),
            ('recent', 'stale_lease', 1, 'queued', 120, -1, 600),
            ('recent', 'stale_lease', 2, 'queued', 120, NULL, 600),
            ('recent', 'solo', 1, 'queued', 120, 100, 600),
            ('recent', 'settled', 1, 'done', 1200, NULL, 600),
            ('recent', 'settled', 2, 'expired', 1200, NULL, 600)
          ) AS d(machine_id, conversation, seq, state, age, lease, expires)
          WHERE a.disabled_at IS NULL AND m.machine_id = d.machine_id;
        INSERT INTO artifacts (account_id, slug, source_content_type, byte_size, expires_at, deleted_at)
        SELECT id, repeat(a.letter, 26), 'text/markdown', a.bytes, now() + a.expiry * interval '1 day',
               CASE WHEN a.deleted THEN now() END
          FROM accounts CROSS JOIN (VALUES ('a', 123, 1, false), ('b', 234, 1, true), ('c', 345, -30, false))
            AS a(letter, bytes, expiry, deleted) WHERE disabled_at IS NULL;
        INSERT INTO webhook_deliveries (provider, content_key, received_at, outcome)
        VALUES ('github', 'accepted', '2025-01-01T00:00:00Z', 'enqueued'),
               ('github', 'stale', '2025-01-01T01:00:00Z', 'unknown');
      `)
      const response = await app(tx).request('/status', internal)
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({
        queue: {
          queued: 11,
          received: 1,
          done: 1,
          expired: 1,
          oldestQueuedSeconds: 901,
          blockedConversations: 3
        },
        hosts: { total: 3, polling: 1, newestHelloSeconds: 2, oldestPollSeconds: 300 },
        artifacts: { count: 1, bytes: 123 },
        webhooks: { accepted: 0, lastAcceptedAt: '2025-01-01T00:00:00.000Z' }
      })
      const metrics = await app(tx).request('/metrics', internal)
      expect(metrics.headers.get('content-type')).toBe('text/plain; version=0.0.4; charset=utf-8')
      expect((await metrics.text()).split('\n')).toEqual(
        expect.arrayContaining([
          '# TYPE kairo_delivery_queued gauge',
          'kairo_delivery_queued 11',
          'kairo_delivery_oldest_seconds 901',
          'kairo_delivery_blocked_conversations 3',
          'kairo_hosts_polling 1',
          'kairo_artifacts_bytes 123',
          'kairo_webhook_last_accepted_timestamp_seconds 1735689600',
          'kairo_ready 1',
          'kairo_build_info{version="test"} 1'
        ])
      )
    })
  })

  it('reports the rolling rejection window without resetting the monotonic counter', async () => {
    let now = Date.parse('2025-01-01T00:00:00Z')
    const counters = createWebhookCounters(() => now)
    const webhooks = createGitHubWebhookRoutes({
      db,
      logger,
      secret: 'test-only',
      counters,
      now: () => now
    })
    const routes = createApp({
      version: 'test',
      db,
      expectedMigration: version,
      logger,
      webhooks,
      webhookCounters: counters
    })
    const reject = () => routes.request('/webhooks/github', { method: 'POST', body: '{}' })
    expect((await reject()).status).toBe(401)
    now += 3_599_000
    expect((await reject()).status).toBe(401)
    expect(await (await routes.request('/status', internal)).json()).toMatchObject({
      webhooks: { accepted: 0, rejectedLastHour: 2, rejected: { invalid_signature: 2 } }
    })
    now += 1_000
    expect((await reject()).status).toBe(401)
    const metrics = await (await routes.request('/metrics', internal)).text()
    expect(metrics.split('\n')).toEqual(
      expect.arrayContaining([
        '# TYPE kairo_webhook_rejected_total counter',
        'kairo_webhook_rejected_total{reason="invalid_signature"} 3',
        'kairo_webhook_rejected_last_hour 2',
        'kairo_webhook_accepted_total 0'
      ])
    )
    now += 3_600_000
    expect(await (await routes.request('/status', internal)).json()).toMatchObject({
      webhooks: { rejectedLastHour: 0, rejected: { invalid_signature: 3 } }
    })
  })
})
