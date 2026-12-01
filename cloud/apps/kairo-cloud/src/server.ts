import { Hono } from 'hono'
import { requestId, type RequestIdVariables } from 'hono/request-id'
import type { Queryable } from './db/pool.js'
import { errorFields, type Logger } from './logger.js'

export type AppDeps = {
  version: string
  db: Queryable
  // The newest migration this build ships; /readyz holds traffic until the database matches it.
  expectedMigration: number
  logger: Logger
  // The identity surface is mounted when configured; the health surface works without it.
  identity?: Hono
  // The connector surface is mounted when configured; the health surface works without it.
  connector?: Hono
}

type Readiness =
  | { ready: true; current: number }
  | { ready: false; db: 'up' | 'down'; reason: string; current?: number | null }

const UNDEFINED_TABLE = '42P01'
const PROBE_PATHS = new Set(['/healthz', '/readyz'])

async function checkReadiness(db: Queryable, expected: number, logger: Logger): Promise<Readiness> {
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
  if (current === expected) return { ready: true, current }
  const reason = (current ?? 0) < expected ? 'migrations_pending' : 'database_ahead_of_build'
  return { ready: false, db: 'up', reason, current }
}

export function createApp(deps: AppDeps): Hono<{ Variables: RequestIdVariables }> {
  const { version, db, expectedMigration, logger } = deps
  const app = new Hono<{ Variables: RequestIdVariables }>()

  app.use(requestId({ limitLength: 128 }))

  // Logs no headers except whether credentials were sent, and the path without its query string.
  app.use(async (c, next) => {
    const started = performance.now()
    await next()
    // Container and proxy health probes run every few seconds; keep them out of info logs.
    const log = PROBE_PATHS.has(c.req.path) ? logger.debug : logger.info
    log('request', {
      requestId: c.get('requestId'),
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      durationMs: Math.round((performance.now() - started) * 10) / 10,
      authorization: c.req.header('authorization') === undefined ? 'absent' : 'present'
    })
  })

  app.get('/healthz', (c) => c.json({ status: 'ok', version }))

  app.get('/readyz', async (c) => {
    const readiness = await checkReadiness(db, expectedMigration, logger)
    if (readiness.ready) {
      return c.json({
        status: 'ready',
        db: 'up',
        migrations: { current: readiness.current, expected: expectedMigration }
      })
    }
    return c.json(
      {
        status: 'not_ready',
        db: readiness.db,
        reason: readiness.reason,
        migrations: { current: readiness.current ?? null, expected: expectedMigration }
      },
      503
    )
  })

  if (deps.identity) app.route('/', deps.identity)
  if (deps.connector) app.route('/', deps.connector)

  app.notFound((c) => c.json({ error: 'not_found' }, 404))

  app.onError((error, c) => {
    logger.error('unhandled request error', {
      requestId: c.get('requestId'),
      ...errorFields(error)
    })
    return c.json({ error: 'internal' }, 500)
  })

  return app
}
