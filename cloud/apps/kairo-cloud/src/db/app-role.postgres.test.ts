import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { latestVersion, loadMigrations, migrate } from './migrate.js'
import { createDatabase, type Database } from './pool.js'
import { createLogger } from '../logger.js'

const databaseUrl = process.env.TEST_DATABASE_URL
const logger = createLogger('error', () => {})

// Proves the production split: migrations run as the owner, the app role is DML-only and may only
// append audit rows, and the backup role is read-only (a role that can write must not be able to
// dump). Role names are injected through `kairo.*_role` so tests never collide.
describe.skipIf(!databaseUrl)('restricted database roles', () => {
  const schema = `kairo_role_test_${randomBytes(6).toString('hex')}`
  const appRole = `kairo_app_test_${randomBytes(6).toString('hex')}`
  const backupRole = `kairo_backup_test_${randomBytes(6).toString('hex')}`
  const appPassword = randomBytes(18).toString('base64url')
  const backupPassword = randomBytes(18).toString('base64url')
  let admin: Database
  let db: Database
  let appDb: Database
  let backupDb: Database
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
    await admin.query(`CREATE ROLE ${appRole} LOGIN PASSWORD '${appPassword}'`)
    await admin.query(`CREATE ROLE ${backupRole} LOGIN PASSWORD '${backupPassword}'`)
    db = createDatabase(
      withOptions(
        url,
        `-c search_path=${schema},public -c kairo.app_role=${appRole} -c kairo.backup_role=${backupRole}`
      ).href,
      logger
    )
    await migrate(db, loadMigrations())
    expect(latestVersion(loadMigrations())).toBeGreaterThanOrEqual(9)

    const appUrl = new URL(url.href)
    appUrl.username = appRole
    appUrl.password = appPassword
    appDb = createDatabase(withOptions(appUrl, `-c search_path=${schema},public`).href, logger)

    const backupUrl = new URL(url.href)
    backupUrl.username = backupRole
    backupUrl.password = backupPassword
    backupDb = createDatabase(
      withOptions(backupUrl, `-c search_path=${schema},public`).href,
      logger
    )

    const inserted = await db.query(
      `INSERT INTO accounts (email, password_hash, totp_secret)
       VALUES ('role-test@example.test', 'x', '\\x00') RETURNING id`
    )
    accountId = String(inserted.rows[0]?.id)
  }, 60_000)

  afterAll(async () => {
    await appDb?.close()
    await backupDb?.close()
    await db?.close()
    try {
      const database = new URL(databaseUrl as string).pathname.slice(1)
      await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
      for (const role of [appRole, backupRole]) {
        await admin?.query(`DROP OWNED BY ${role}`)
        await admin?.query(`REVOKE ALL ON DATABASE ${database} FROM ${role}`)
        await admin?.query(`DROP ROLE IF EXISTS ${role}`)
      }
    } catch {
      // A leftover test role is harmless; the next run uses a fresh name.
    }
    await admin?.close()
  })

  it('cannot create or drop tables even though normal DML works', async () => {
    await expect(
      appDb.query(`CREATE TABLE ${schema}.forbidden (id integer)`)
    ).rejects.toMatchObject({ code: '42501' })
    await expect(appDb.query(`DROP TABLE ${schema}.audit_events`)).rejects.toMatchObject({
      code: '42501'
    })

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

    await expect(appDb.query(`DELETE FROM ${schema}.audit_events`)).rejects.toMatchObject({
      code: '42501'
    })
    await expect(appDb.query(`SELECT * FROM ${schema}.audit_events`)).rejects.toMatchObject({
      code: '42501'
    })
    await expect(
      appDb.query(`UPDATE ${schema}.audit_events SET kind = 'rewritten'`)
    ).rejects.toMatchObject({ code: '42501' })
    await expect(appDb.query(`TRUNCATE ${schema}.audit_events`)).rejects.toMatchObject({
      code: '42501'
    })
  })

  it('can read the console audit columns but never detail', async () => {
    await expect(
      appDb.query(`INSERT INTO ${schema}.audit_events (kind) VALUES ('console_row')`)
    ).resolves.toBeDefined()
    await expect(
      appDb.query(`SELECT count(*)::int AS count FROM ${schema}.console_sessions`)
    ).resolves.toBeDefined()

    await expect(
      appDb.query(
        `SELECT kind, created_at, account_id, machine_id FROM ${schema}.audit_events ORDER BY created_at`
      )
    ).resolves.toBeDefined()
    await expect(appDb.query(`SELECT detail FROM ${schema}.audit_events`)).rejects.toMatchObject({
      code: '42501'
    })
    await expect(appDb.query(`SELECT id, kind FROM ${schema}.audit_events`)).rejects.toMatchObject({
      code: '42501'
    })
  })

  it('has no path to audit deletion: the prune function is gone', async () => {
    const present = await appDb.query(
      `SELECT to_regprocedure('${schema}.kairo_prune_audit_events(text,integer)') AS present`
    )
    expect(present.rows[0]?.present).toBeNull()
    await expect(
      appDb.query(`SELECT ${schema}.kairo_prune_audit_events('${schema}', 1)`)
    ).rejects.toThrow()
  })

  it('cannot rewrite the migration ledger', async () => {
    await expect(
      appDb.query(`INSERT INTO ${schema}.schema_migrations (version, name, checksum)
                   VALUES (9999, 'forged', 'x')`)
    ).rejects.toMatchObject({ code: '42501' })
    await expect(appDb.query(`DELETE FROM ${schema}.schema_migrations`)).rejects.toMatchObject({
      code: '42501'
    })
    await expect(
      appDb.query(`SELECT max(version) AS version FROM ${schema}.schema_migrations`)
    ).resolves.toBeDefined()
  })

  it('gives the backup role a complete read-only view', async () => {
    // SELECT everywhere, including audit_events, so pg_dump --no-privileges is complete.
    await expect(
      backupDb.query(`SELECT count(*)::int AS count FROM ${schema}.audit_events`)
    ).resolves.toBeDefined()
    await expect(
      backupDb.query(`SELECT count(*)::int AS count FROM ${schema}.accounts`)
    ).resolves.toBeDefined()
    await expect(
      backupDb.query('SELECT max(version) FROM schema_migrations')
    ).resolves.toBeDefined()

    // ...and no way to write, change the schema or the ledger.
    await expect(
      backupDb.query(`INSERT INTO ${schema}.audit_events (kind) VALUES ('backup_row')`)
    ).rejects.toMatchObject({ code: '42501' })
    await expect(backupDb.query(`DELETE FROM ${schema}.audit_events`)).rejects.toMatchObject({
      code: '42501'
    })
    await expect(
      backupDb.query(`UPDATE ${schema}.accounts SET display_name = 'backup' WHERE id = $1`, [
        accountId
      ])
    ).rejects.toMatchObject({ code: '42501' })
    await expect(
      backupDb.query(`CREATE TABLE ${schema}.backup_ddl (id integer)`)
    ).rejects.toMatchObject({ code: '42501' })
    await expect(
      backupDb.query(`INSERT INTO ${schema}.schema_migrations (version, name, checksum)
                   VALUES (9998, 'forged', 'x')`)
    ).rejects.toMatchObject({ code: '42501' })
  })
})
