import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { ConfigError, parseDatabaseUrl } from '../config.js'
import { createLogger, errorFields, type Logger } from '../logger.js'
import { createDatabase, type Database, type Queryable, type Row } from './pool.js'

// Same relative path from src/db (tsx) and dist/db (node).
export const MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations/', import.meta.url))

const FILE_NAME = /^(\d{4})_([a-z0-9_]+)\.sql$/
// Arbitrary constant shared by every runner so concurrent `migrate` calls serialize.
const MIGRATION_LOCK_KEY = '7318046219504417'
// A migration transaction that loses a catalog race is retried whole; see `isRetryable`.
const MIGRATION_ATTEMPTS = 8

export type Migration = { version: number; name: string; checksum: string; sql: string }
export type AppliedMigration = { version: number; name: string; checksum: string }
export type MigrationPlan = { applied: AppliedMigration[]; pending: Migration[] }

export class MigrationError extends Error {
  override name = 'MigrationError'
}

export function checksumOf(sql: string): string {
  return createHash('sha256').update(sql).digest('hex')
}

// Every .sql file must follow NNNN_name.sql: a misnamed file is an error, not silently skipped.
export function loadMigrations(dir: string = MIGRATIONS_DIR): Migration[] {
  const migrations = readdirSync(dir)
    .filter((file) => file.endsWith('.sql'))
    .map((file) => {
      const match = FILE_NAME.exec(file)
      if (!match?.[1] || !match[2]) {
        throw new MigrationError(`${file}: migration files must be named NNNN_lower_snake.sql`)
      }
      const sql = readFileSync(`${dir}/${file}`, 'utf8')
      return { version: Number(match[1]), name: match[2], checksum: checksumOf(sql), sql }
    })
    .sort((a, b) => a.version - b.version)
  for (let i = 1; i < migrations.length; i += 1) {
    if (migrations[i]?.version === migrations[i - 1]?.version) {
      throw new MigrationError(`duplicate migration version ${migrations[i]?.version}`)
    }
  }
  return migrations
}

export function latestVersion(migrations: readonly Migration[]): number {
  return migrations.at(-1)?.version ?? 0
}

// Forward-only: an applied file that changed or vanished means this build disagrees with the database.
export function planMigrations(
  files: readonly Migration[],
  applied: readonly AppliedMigration[]
): MigrationPlan {
  const byVersion = new Map(files.map((file) => [file.version, file]))
  for (const row of applied) {
    const file = byVersion.get(row.version)
    if (!file) {
      throw new MigrationError(
        `database has migration ${row.version} (${row.name}) that this build does not ship`
      )
    }
    if (file.checksum !== row.checksum) {
      throw new MigrationError(
        `migration ${row.version} (${row.name}) was changed after it was applied: ` +
          `database checksum ${row.checksum}, file checksum ${file.checksum}`
      )
    }
  }
  const done = new Set(applied.map((row) => row.version))
  return { applied: [...applied], pending: files.filter((file) => !done.has(file.version)) }
}

function toApplied(row: Row): AppliedMigration {
  const { version, name, checksum } = row
  if (typeof version !== 'number' || typeof name !== 'string' || typeof checksum !== 'string') {
    throw new MigrationError('schema_migrations has an unexpected row shape')
  }
  return { version, name, checksum }
}

async function readApplied(tx: Queryable): Promise<AppliedMigration[]> {
  const exists = await tx.query("SELECT to_regclass('schema_migrations') IS NOT NULL AS present")
  if (exists.rows[0]?.present !== true) {
    return []
  }
  const result = await tx.query(
    'SELECT version, name, checksum FROM schema_migrations ORDER BY version'
  )
  return result.rows.map(toApplied)
}

const CREATE_LEDGER = `CREATE TABLE IF NOT EXISTS schema_migrations (
  version integer PRIMARY KEY,
  name text NOT NULL,
  checksum text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now()
)`

export type MigrateResult = { plan: MigrationPlan; appliedNow: number[] }

// Postgres aborts a statement that updates a catalog row another session changed concurrently with
// `XX000 tuple concurrently updated`, and reports serialization/deadlock failures as 40001/40P01.
// The advisory lock serializes runners, but not every catalog writer: `GRANT ... ON DATABASE` in
// 0008 updates the shared pg_database ACL tuple, and an operator or test cleanup that REVOKEs the
// same tuple aborts one side. Retrying is safe because each attempt is one transaction that either
// applies the file and its ledger row or rolls back completely.
function isRetryable(error: unknown): boolean {
  const code = (error as { code?: unknown }).code
  if (code === '40001' || code === '40P01') {
    return true
  }
  return (
    code === 'XX000' &&
    /tuple concurrently updated|deadlock detected/i.test(String((error as Error).message))
  )
}

// Each file runs in its own transaction under a transaction-scoped advisory lock, and the ledger is
// re-read under that lock, so a second runner (or a rerun) skips what the first already applied.
export async function migrate(
  db: Pick<Database, 'withTransaction'>,
  files: readonly Migration[],
  options: { dryRun?: boolean; logger?: Logger } = {}
): Promise<MigrateResult> {
  const plan = await db.withTransaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK_KEY])
    if (!options.dryRun) {
      await tx.query(CREATE_LEDGER)
    }
    return planMigrations(files, await readApplied(tx))
  })
  if (options.dryRun) {
    return { plan, appliedNow: [] }
  }

  const appliedNow: number[] = []
  for (const migration of plan.pending) {
    const ran = await applyOnce(db, files, migration, options.logger)
    if (ran) {
      appliedNow.push(migration.version)
      options.logger?.info('migration applied', {
        version: migration.version,
        name: migration.name
      })
    }
  }
  return { plan, appliedNow }
}

async function applyOnce(
  db: Pick<Database, 'withTransaction'>,
  files: readonly Migration[],
  migration: Migration,
  logger?: Logger
): Promise<boolean> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await db.withTransaction(async (tx) => {
        await tx.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK_KEY])
        planMigrations(files, await readApplied(tx))
        const existing = await tx.query('SELECT 1 FROM schema_migrations WHERE version = $1', [
          migration.version
        ])
        if (existing.rows.length > 0) {
          return false
        }
        await tx.query(migration.sql)
        // ON CONFLICT keeps the ledger write idempotent even if a lock is ever bypassed.
        const ledger = await tx.query(
          `INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)
           ON CONFLICT (version) DO NOTHING`,
          [migration.version, migration.name, migration.checksum]
        )
        return (ledger.rowCount ?? 0) > 0
      })
    } catch (error) {
      if (attempt >= MIGRATION_ATTEMPTS || !isRetryable(error)) {
        throw error
      }
      logger?.warn('migration retried after a concurrent catalog change', {
        version: migration.version,
        attempt
      })
      // Backoff with jitter so two retrying runners do not collide again in lockstep.
      await new Promise((resolve) => setTimeout(resolve, 20 * attempt + Math.random() * 40))
    }
  }
}

const label = (m: { version: number; name: string }): string =>
  `${String(m.version).padStart(4, '0')}_${m.name}`

export function describePlan(plan: MigrationPlan): string {
  const lines = plan.applied.map((m) => `  applied  ${label(m)}`)
  lines.push(
    ...plan.pending.map((m) => `  pending  ${label(m)}  sha256:${m.checksum.slice(0, 12)}`)
  )
  if (plan.pending.length === 0) {
    lines.push('  (up to date)')
  }
  return lines.join('\n')
}

async function main(argv: readonly string[]): Promise<number> {
  const unknown = argv.filter((arg) => arg !== '--dry-run')
  if (unknown.length > 0) {
    process.stderr.write(`usage: migrate [--dry-run]\nunknown argument: ${unknown.join(' ')}\n`)
    return 2
  }
  const dryRun = argv.includes('--dry-run')
  let databaseUrl: string
  try {
    databaseUrl = parseDatabaseUrl(process.env)
  } catch (error) {
    if (!(error instanceof ConfigError)) {
      throw error
    }
    process.stderr.write(`${error.message}\n`)
    return 1
  }
  const logger = createLogger(process.env.LOG_LEVEL === 'debug' ? 'debug' : 'info')
  const db = createDatabase(databaseUrl, logger)
  try {
    const files = loadMigrations()
    const { plan, appliedNow } = await migrate(db, files, { dryRun, logger })
    if (dryRun) {
      process.stdout.write(`migration plan (dry run, nothing applied):\n${describePlan(plan)}\n`)
    } else {
      logger.info('migrations complete', { applied: appliedNow, latest: latestVersion(files) })
    }
    return 0
  } catch (error) {
    logger.error('migration failed', errorFields(error))
    return 1
  } finally {
    await db.close()
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2))
}
