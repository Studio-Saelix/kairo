import { Hono } from 'hono'
import { requestId, type RequestIdVariables } from 'hono/request-id'
import type { Queryable } from './db/pool.js'
import { checkReadiness, type Readiness } from './db/readiness.js'
import { hostKey, requestHostKey } from './host-routing.js'
import { errorFields, type Logger } from './logger.js'
import { formatCloudMetrics } from './monitoring/cloud-metrics.js'
import { readCloudStatus } from './monitoring/cloud-status.js'
import { redactSkillRequestPath } from './skills/skill-request-path.js'
import { createWebhookCounters, type WebhookCounters } from './webhooks/webhook-counters.js'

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
  webhookCounters?: WebhookCounters
  // The artifact surface (/v1/artifacts and /a/{slug}) is mounted when a public origin is set.
  artifacts?: Hono
  // The skill surface is mounted only when SKILL_SHARING_ENABLED is on: off means no route exists.
  skills?: Hono
  // The console (/admin) is mounted when identity is configured. It answers only on the identity
  // host, like every non-/a surface.
  // oxlint-disable-next-line typescript/no-explicit-any -- SAFETY: console routes carry their own session Variables environment and are mounted behind createApp.
  console?: Hono<any>
  // Both public origins, when artifact pages exist. Every non-probe request must name one of them:
  // /a/* answers only on the artifact origin and everything else only on the identity origin.
  hosts?: Readonly<{ identity: string; artifacts: string; trustedProxyHops: number }>
}

const MONITORING_PATHS = new Set(['/status', '/metrics'])
const PROBE_PATHS = new Set(['/healthz', '/readyz', ...MONITORING_PATHS])
const MONITORING_HOST = /^(?:app|localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i

export function createApp(deps: AppDeps): Hono<{ Variables: RequestIdVariables }> {
  const { db, expectedMigration, logger } = deps
  const counters = deps.webhookCounters ?? createWebhookCounters()
  const app = new Hono<{ Variables: RequestIdVariables }>()
  let lastReadinessProblem: string | null = null

  const noteReadiness = (readiness: Readiness): void => {
    if (readiness.ready) {
      if (lastReadinessProblem !== null) {
        lastReadinessProblem = null
        logger.info('readiness restored', {
          current: readiness.current,
          expected: expectedMigration
        })
      }
      return
    }
    const signature = [
      readiness.reason,
      readiness.current ?? 'null',
      readiness.missing?.join(',') ?? ''
    ].join(':')
    if (signature === lastReadinessProblem) {
      return
    }
    lastReadinessProblem = signature
    logger.warn('readiness failed', {
      reason: readiness.reason,
      current: readiness.current ?? null,
      expected: expectedMigration,
      ...(readiness.missing === undefined ? {} : { missingTables: readiness.missing })
    })
  }

  const readinessForProbe = async () => {
    const readiness = await checkReadiness(db, expectedMigration, logger)
    noteReadiness(readiness)
    return readiness
  }

  const statusForProbe = async () =>
    readCloudStatus(db, await readinessForProbe(), counters, deps.version, logger)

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
      path: redactSkillRequestPath(c.req.path),
      status: c.res.status,
      durationMs: Math.round((performance.now() - started) * 10) / 10,
      authorization: c.req.header('authorization') === undefined ? 'absent' : 'present'
    })
  })

  app.use('*', async (c, next) => {
    if (MONITORING_PATHS.has(c.req.path)) {
      c.header('Cache-Control', 'no-store')
      if (
        !MONITORING_HOST.test(c.req.header('host') ?? '') ||
        c.req.header('x-forwarded-host') !== undefined
      ) {
        return c.json({ error: 'not_found' }, 404)
      }
    }
    return next()
  })

  // Why before every router: a tunnel forwards every Host straight to this process, so Caddy is
  // not the separation. A third hostname or a missing Host is a miss, never an implicit identity.
  if (deps.hosts) {
    const identityHost = hostKey(deps.hosts.identity)
    const artifactsHost = hostKey(deps.hosts.artifacts)
    const hops = deps.hosts.trustedProxyHops
    app.use('*', async (c, next) => {
      if (PROBE_PATHS.has(c.req.path)) {
        return next()
      }
      const host = requestHostKey(c, hops)
      if (c.req.path.startsWith('/a/')) {
        if (artifactsHost !== null && host === artifactsHost) {
          return next()
        }
        c.header('Cache-Control', 'no-store')
        return c.json({ code: 'artifact_not_found' }, 404)
      }
      if (identityHost !== null && host === identityHost) {
        return next()
      }
      return c.json({ error: 'not_found' }, 404)
    })
  }

  app.get('/healthz', (c) => c.json({ status: 'ok' }))

  app.get('/readyz', async (c) => {
    const readiness = await readinessForProbe()
    // Unauthenticated callers learn only whether traffic should be routed here; the reason and
    // versions are for the operator's log.
    return c.json({ ready: readiness.ready }, readiness.ready ? 200 : 503)
  })

  app.get('/status', async (c) => {
    const status = await statusForProbe()
    return c.json(status, status.ready ? 200 : 503)
  })

  app.get('/metrics', async (c) => {
    c.header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
    return c.body(formatCloudMetrics(await statusForProbe()))
  })

  if (deps.identity) {
    app.route('/', deps.identity)
  }
  if (deps.connector) {
    app.route('/', deps.connector)
  }
  if (deps.webhooks) {
    app.route('/', deps.webhooks)
  }
  if (deps.artifacts) {
    app.route('/', deps.artifacts)
  }
  if (deps.skills) {
    app.route('/', deps.skills)
  }
  if (deps.console) {
    app.route('/', deps.console)
  }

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
