import { Hono } from 'hono'
import { requestId, type RequestIdVariables } from 'hono/request-id'
import type { Queryable } from './db/pool.js'
import { hostKey, requestHostKey } from './host-routing.js'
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
  // The GitHub webhook surface is mounted when a webhook secret is configured.
  webhooks?: Hono
  // The artifact surface (/v1/artifacts and /a/{slug}) is mounted when a public origin is set.
  artifacts?: Hono
  // Both public origins, when artifact pages exist. Every non-probe request must name one of them:
  // /a/* answers only on the artifact origin and everything else only on the identity origin.
  hosts?: Readonly<{ identity: string; artifacts: string; trustedProxyHops: number }>
}

type Readiness =
  | { ready: true; current: number }
  | {
      ready: false
      db: 'up' | 'down'
      reason: string
      current?: number | null
      missing?: readonly string[]
    }

const UNDEFINED_TABLE = '42P01'
const PROBE_PATHS = new Set(['/healthz', '/readyz'])
// A restore can restore the ledger but omit a table; the version alone is not a working schema.
const REQUIRED_TABLES = [
  'accounts',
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
  'webhook_deliveries',
  'github_links',
  'github_installations',
  'github_pending_links',
  'github_app_settings',
  'audit_events',
  'artifacts',
  'artifact_edit_tokens',
  'artifact_idempotency'
] as const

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

export function createApp(deps: AppDeps): Hono<{ Variables: RequestIdVariables }> {
  const { db, expectedMigration, logger } = deps
  const app = new Hono<{ Variables: RequestIdVariables }>()
  let lastReadinessProblem: string | null = null

  const noteReadiness = (readiness: Readiness): void => {
    if (readiness.ready) {
      if (lastReadinessProblem !== null) {
        lastReadinessProblem = null
        logger.info('readiness restored', { current: readiness.current, expected: expectedMigration })
      }
      return
    }
    const signature = [
      readiness.reason,
      readiness.current ?? 'null',
      readiness.missing?.join(',') ?? ''
    ].join(':')
    if (signature === lastReadinessProblem) return
    lastReadinessProblem = signature
    logger.warn('readiness failed', {
      reason: readiness.reason,
      current: readiness.current ?? null,
      expected: expectedMigration,
      ...(readiness.missing === undefined ? {} : { missingTables: readiness.missing })
    })
  }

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

  // Why before every router: a tunnel forwards every Host straight to this process, so Caddy is
  // not the separation. A third hostname or a missing Host is a miss, never an implicit identity.
  if (deps.hosts) {
    const identityHost = hostKey(deps.hosts.identity)
    const artifactsHost = hostKey(deps.hosts.artifacts)
    const hops = deps.hosts.trustedProxyHops
    app.use('*', async (c, next) => {
      if (PROBE_PATHS.has(c.req.path)) return next()
      const host = requestHostKey(c, hops)
      if (c.req.path.startsWith('/a/')) {
        if (artifactsHost !== null && host === artifactsHost) return next()
        c.header('Cache-Control', 'no-store')
        return c.json({ code: 'artifact_not_found' }, 404)
      }
      if (identityHost !== null && host === identityHost) return next()
      return c.json({ error: 'not_found' }, 404)
    })
  }

  app.get('/healthz', (c) => c.json({ status: 'ok' }))

  app.get('/readyz', async (c) => {
    const readiness = await checkReadiness(db, expectedMigration, logger)
    noteReadiness(readiness)
    // Unauthenticated callers learn only whether traffic should be routed here; the reason and
    // versions are for the operator's log.
    return c.json({ ready: readiness.ready }, readiness.ready ? 200 : 503)
  })

  if (deps.identity) app.route('/', deps.identity)
  if (deps.connector) app.route('/', deps.connector)
  if (deps.webhooks) app.route('/', deps.webhooks)
  if (deps.artifacts) app.route('/', deps.artifacts)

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
