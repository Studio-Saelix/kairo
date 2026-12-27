import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createLogger } from '../logger.js'
import { createApp } from '../server.js'
import { checksumOf, latestVersion, loadMigrations, migrate } from './migrate.js'
import { createDatabase, type Database } from './pool.js'

const databaseUrl = process.env.TEST_DATABASE_URL
const silent = createLogger('error', () => {})

// Each run gets its own schema so it can share a database with other suites.
describe.skipIf(!databaseUrl)('migrations against PostgreSQL', () => {
  const schema = `kairo_cloud_test_${randomBytes(6).toString('hex')}`
  let admin: Database
  let db: Database

  beforeAll(async () => {
    // describe.skipIf guarantees the URL here.
    const url = new URL(databaseUrl as string)
    admin = createDatabase(url.href, silent)
    await admin.query(`CREATE SCHEMA ${schema}`)
    url.searchParams.set('options', `-c search_path=${schema},public`)
    db = createDatabase(url.href, silent)
  })

  afterAll(async () => {
    await db?.close()
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await admin?.close()
  })

  it('applies 0001_init to a fresh database, then reruns as a no-op', async () => {
    const files = loadMigrations()
    const first = await migrate(db, files)
    expect(first.appliedNow).toEqual(files.map((m) => m.version))
    const second = await migrate(db, files)
    expect(second.appliedNow).toEqual([])

    const tables = await db.query(
      'SELECT table_name FROM information_schema.tables WHERE table_schema = $1 ORDER BY 1',
      [schema]
    )
    expect(tables.rows.map((row) => row.table_name)).toEqual([
      'accounts',
      'artifact_edit_tokens',
      'artifact_idempotency',
      'artifacts',
      'audit_events',
      'auth_codes',
      'connector_hosts',
      'console_sessions',
      'deliveries',
      'github_app_settings',
      'github_installations',
      'github_links',
      'github_pending_links',
      'host_bots',
      'host_key_nonces',
      'host_keys',
      'host_triggers',
      'host_work',
      'host_work_reports',
      'machines',
      'refresh_tokens',
      'schema_migrations',
      'server_sign_in_requests',
      'session_families',
      'sessions',
      'skill_idempotency',
      'skill_package_uploads',
      'skill_package_versions',
      'skill_packages',
      'skill_shares',
      'team_members',
      'teams',
      'webhook_deliveries'
    ])

    const app = createApp({
      version: 'test',
      db,
      expectedMigration: latestVersion(files),
      logger: silent
    })
    expect((await app.request('/readyz')).status).toBe(200)
  })

  it('serializes concurrent runners so each file applies once', async () => {
    const files = [
      ...loadMigrations(),
      {
        version: 9001,
        name: 'probe',
        sql: 'CREATE TABLE probe ()',
        checksum: checksumOf('CREATE TABLE probe ()')
      }
    ]
    const results = await Promise.all([migrate(db, files), migrate(db, files)])
    expect(results.flatMap((r) => r.appliedNow)).toEqual([9001])
  })

  it('refuses to run when an applied file changed', async () => {
    const files = loadMigrations().map((m) =>
      m.version === 1 ? { ...m, checksum: checksumOf(`${m.sql}\n-- edited`) } : m
    )
    await expect(migrate(db, files)).rejects.toThrow(/was changed after it was applied/)
  })

  it('enforces the delivery queue invariants', async () => {
    const [account] = (
      await db.query(
        "INSERT INTO accounts (email, password_hash, totp_secret) VALUES ('Owner@Example.test', 'x', '\\x00') RETURNING id"
      )
    ).rows
    await db.query('INSERT INTO machines (account_id, machine_id) VALUES ($1, $2)', [
      account?.id,
      'm-1'
    ])
    const insert = (seq: number, dedupe: string) =>
      db.query(
        `INSERT INTO deliveries (account_id, machine_id, conversation_key, seq, kind, dedupe_key, payload, expires_at)
         VALUES ($1, 'm-1', 'c', $2, 'trigger', $3, '{}', now() + interval '1 hour')`,
        [account?.id, seq, dedupe]
      )
    await insert(1, 'github:a')
    await expect(insert(2, 'github:a')).rejects.toMatchObject({ code: '23505' })
    await expect(insert(1, 'github:b')).rejects.toMatchObject({ code: '23505' })
    await expect(
      db.query("UPDATE deliveries SET state = 'done' WHERE dedupe_key = 'github:a'")
    ).rejects.toMatchObject({ code: '23514' })
    await expect(
      db.query(
        "INSERT INTO accounts (email, password_hash, totp_secret) VALUES ('owner@example.TEST', 'x', '\\x00')"
      )
    ).rejects.toMatchObject({ code: '23505' })
  })
})
