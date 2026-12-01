import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { latestVersion, loadMigrations, migrate } from './migrate.js'
import { createDatabase, type Database } from './pool.js'
import { createLogger } from '../logger.js'

const databaseUrl = process.env.TEST_DATABASE_URL
const logger = createLogger('error', () => {})

// Proves the production split: migrations run as the owner, the app role is DML-only and may only
// append audit rows. The role name is injected through `kairo.app_role` so tests never collide.
describe.skipIf(!databaseUrl)('restricted app database role', () => {
  const schema = `kairo_role_test_${randomBytes(6).toString('hex')}`
  const role = `kairo_app_test_${randomBytes(6).toString('hex')}`
  const password = randomBytes(18).toString('base64url')
  let admin: Database
  let db: Database
  let appDb: Database
  let accountId: string

  const withOptions = (url: URL, options: string): URL => {
    const next = new URL(url.href)
    next.searchParams.set('options', options)
    return next
  }

  beforeAll(async () => {
    const url = new URL(databaseUrl as string)
    admin = createDatabase(url.href, logger)
    await admin.query(`CREATE SCHEMA ${schema}`)
    await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${password}'`)
    db = createDatabase(
      withOptions(url, `-c search_path=${schema},public -c kairo.app_role=${role}`).href,
      logger
    )
    await migrate(db, loadMigrations())
    expect(latestVersion(loadMigrations())).toBeGreaterThanOrEqual(8)

    const appUrl = new URL(url.href)
    appUrl.username = role
    appUrl.password = password
    appDb = createDatabase(withOptions(appUrl, `-c search_path=${schema},public`).href, logger)

    const inserted = await db.query(
      `INSERT INTO accounts (email, password_hash, totp_secret)
       VALUES ('role-test@example.test', 'x', '\\x00') RETURNING id`
    )
    accountId = String(inserted.rows[0]?.id)
  }, 60_000)

  afterAll(async () => {
    await appDb?.close()
    await db?.close()
    try {
      await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
      await admin?.query(`DROP OWNED BY ${role}`)
      await admin?.query(
        `REVOKE ALL ON DATABASE ${new URL(databaseUrl as string).pathname.slice(1)} FROM ${role}`
      )
      await admin?.query(`DROP ROLE IF EXISTS ${role}`)
    } catch {
      // A leftover test role is harmless; the next run uses a fresh name.
    }
    await admin?.close()
  })

  it('cannot create or drop tables even though normal DML works', async () => {
    await expect(appDb.query(`CREATE TABLE ${schema}.forbidden (id integer)`)).rejects.toMatchObject(
      { code: '42501' }
    )
    await expect(
      appDb.query(`DROP TABLE ${schema}.audit_events`)
    ).rejects.toMatchObject({ code: '42501' })

    await expect(
      appDb.query(`UPDATE ${schema}.accounts SET display_name = 'app' WHERE id = $1`, [accountId])
    ).resolves.toBeDefined()
    await expect(
      appDb.query(`SELECT count(*)::int AS count FROM ${schema}.accounts`)
    ).resolves.toBeDefined()
  })

  it('can append audit rows but never read, change or delete them', async () => {
    await expect(
      appDb.query(`INSERT INTO ${schema}.audit_events (kind) VALUES ('app_row')`)
    ).resolves.toBeDefined()

    await expect(
      appDb.query(`DELETE FROM ${schema}.audit_events`)
    ).rejects.toMatchObject({ code: '42501' })
    await expect(
      appDb.query(`SELECT * FROM ${schema}.audit_events`)
    ).rejects.toMatchObject({ code: '42501' })
    await expect(
      appDb.query(`UPDATE ${schema}.audit_events SET kind = 'rewritten'`)
    ).rejects.toMatchObject({ code: '42501' })

    const pruned = await appDb.query('SELECT kairo_prune_audit_events($1, 90) AS count', [schema])
    expect(Number(pruned.rows[0]?.count)).toBe(0)
  })

  it('cannot rewrite the migration ledger', async () => {
    await expect(
      appDb.query(`INSERT INTO ${schema}.schema_migrations (version, name, checksum)
                   VALUES (9999, 'forged', 'x')`)
    ).rejects.toMatchObject({ code: '42501' })
    await expect(
      appDb.query(`DELETE FROM ${schema}.schema_migrations`)
    ).rejects.toMatchObject({ code: '42501' })
    await expect(
      appDb.query(`SELECT max(version) AS version FROM ${schema}.schema_migrations`)
    ).resolves.toBeDefined()
  })
})
