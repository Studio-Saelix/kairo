import type { Queryable } from './pool.js'
import { errorFields, type Logger } from '../logger.js'

export type Readiness =
  | { ready: true; current: number }
  | {
      ready: false
      db: 'up' | 'down'
      reason: string
      current?: number | null
      missing?: readonly string[]
    }

const UNDEFINED_TABLE = '42P01'

// A restore can restore the ledger but omit a table; the version alone is not a working schema.
export const REQUIRED_TABLES = [
  'accounts',
  'teams',
  'team_members',
  'server_sign_in_requests',
  'auth_codes',
  'sessions',
  'session_families',
  'refresh_tokens',
  'machines',
  'host_keys',
  'host_key_nonces',
  'connector_hosts',
  'host_bots',
  'host_triggers',
  'deliveries',
  'host_work_reports',
  'host_work',
  'webhook_deliveries',
  'github_links',
  'github_installations',
  'github_pending_links',
  'github_app_settings',
  'audit_events',
  'artifacts',
  'artifact_edit_tokens',
  'artifact_idempotency',
  'console_sessions',
  'skill_packages',
  'skill_package_versions',
  'skill_package_uploads',
  'skill_shares',
  'skill_idempotency'
] as const

export async function checkReadiness(
  db: Queryable,
  expected: number,
  logger: Logger
): Promise<Readiness> {
  let current: number | null
  try {
    const result = await db.query('SELECT max(version) AS version FROM schema_migrations')
    const value = result.rows[0]?.version
    current = typeof value === 'number' ? value : null
  } catch (error) {
    if ((error as { code?: unknown }).code === UNDEFINED_TABLE) {
      return { ready: false, db: 'up', reason: 'migrations_not_applied', current: null }
    }
    logger.warn('readiness database check failed', errorFields(error))
    return { ready: false, db: 'down', reason: 'database_unavailable' }
  }
  if (current !== expected) {
    const reason = (current ?? 0) < expected ? 'migrations_pending' : 'database_ahead_of_build'
    return { ready: false, db: 'up', reason, current }
  }
  try {
    const result = await db.query(
      `SELECT t AS name FROM unnest($1::text[]) AS t WHERE to_regclass(t) IS NULL`,
      [REQUIRED_TABLES]
    )
    const missing = result.rows
      .map((row) => row.name)
      .filter((name): name is string => typeof name === 'string' && name.length > 0)
    if (missing.length > 0) {
      return { ready: false, db: 'up', reason: 'schema_incomplete', current, missing }
    }
  } catch (error) {
    logger.warn('readiness table check failed', errorFields(error))
    return { ready: false, db: 'down', reason: 'database_unavailable', current }
  }
  return { ready: true, current }
}
