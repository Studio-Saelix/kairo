import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { Database } from '../db/pool.js'
import type { enqueueDeliveryIn } from '../connector/connector-queue.js'
import { TokenBucket, type TokenBucketOptions } from '../connector/connector-throttle.js'
import type { AppBotUserIdResolver } from '../github/github-app-bot.js'
import { loadAppBotUserId } from '../github/github-store.js'
import { clientIpFrom } from '../identity/client-ip.js'
import { insertAuditEvent } from '../identity/identity-store.js'
import { errorFields, type Logger } from '../logger.js'
import { verifyGitHubSignature } from './github-signature.js'
import {
  InstallationLifecycleSchema,
  normalizeGitHubEvent
} from './github-webhook-payload.js'
import {
  applyInstallationLifecycle,
  ingestGitHubEvent,
  resolveInstallation
} from './github-webhook-store.js'

export const GITHUB_WEBHOOK_MAX_BYTES = 5 * 1024 * 1024
// A signed GitHub delivery is rare; a burst of unauthenticated bodies is not. This only needs to
// absorb GitHub's retries while making a single-address flood cheap to reject before any buffer.
export const WEBHOOK_RATE_LIMIT: TokenBucketOptions = { capacity: 120, refillPerMs: 1 / 1_000 }
// At 5 MB per body, a handful of concurrent buffers is already 40 MB; more is an OOM lever.
export const WEBHOOK_MAX_CONCURRENT_BODIES = 8
const REJECTION_LOG_INTERVAL_MS = 5_000
const CONTROL_AND_BIDI = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g

export type WebhookCounters = Readonly<{
  hit(outcome: string): void
  snapshot(): Readonly<Record<string, number>>
}>

// Aggregate only: one counter per outcome, never per delivery or actor.
export function createWebhookCounters(): WebhookCounters {
  const counts = new Map<string, number>()
  return {
    hit(outcome) {
      counts.set(outcome, (counts.get(outcome) ?? 0) + 1)
    },
    snapshot() {
      return Object.fromEntries(counts)
    }
  }
}

export type GitHubWebhookDeps = Readonly<{
  db: Database
  logger: Logger
  secret: string
  counters?: WebhookCounters
  // Injected so a failing queue can prove the rollback.
  enqueue?: typeof enqueueDeliveryIn
  // The ingest path resolves the App bot id itself; absent means stored-id-only (tests, older wiring).
  appBot?: AppBotUserIdResolver
  now?: () => number
  // 0 when the process is reached directly; 1 behind Caddy (the production Compose value).
  trustedProxyHops?: number
  rateLimit?: TokenBucketOptions
  maxConcurrentBodies?: number
  rejectionLogIntervalMs?: number
}>

export function createGitHubWebhookRoutes(deps: GitHubWebhookDeps): Hono {
  const { db, logger, secret } = deps
  const counters = deps.counters ?? createWebhookCounters()
  const now = deps.now ?? (() => Date.now())
  const appBot = deps.appBot ?? { resolve: () => loadAppBotUserId(db) }
  const trustedProxyHops = deps.trustedProxyHops ?? 0
  const limiter = new TokenBucket({ ...WEBHOOK_RATE_LIMIT, ...deps.rateLimit, now })
  const maxConcurrentBodies = deps.maxConcurrentBodies ?? WEBHOOK_MAX_CONCURRENT_BODIES
  const rejectionLogIntervalMs = deps.rejectionLogIntervalMs ?? REJECTION_LOG_INTERVAL_MS
  const rejectionLogs = new Map<string, { at: number; suppressed: number }>()
  let activeBodies = 0
  const router = new Hono()

  const clientIp = (c: Context): string | null => {
    const incoming = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)
      ?.incoming
    return clientIpFrom(
      c.req.header('x-forwarded-for'),
      incoming?.socket?.remoteAddress,
      trustedProxyHops
    )
  }

  // One aggregate line per reason per interval, not one row and line per unauthenticated request.
  const logRejection = (reason: string, extra: Record<string, unknown> = {}): void => {
    const at = now()
    const entry = rejectionLogs.get(reason) ?? { at: 0, suppressed: 0 }
    if (at - entry.at < rejectionLogIntervalMs) {
      entry.suppressed += 1
      rejectionLogs.set(reason, entry)
      return
    }
    const suppressed = entry.suppressed
    rejectionLogs.set(reason, { at, suppressed: 0 })
    logger.info('github webhook rejected', {
      reason,
      count: counters.snapshot()[reason] ?? 0,
      ...(suppressed > 0 ? { suppressed } : {}),
      ...extra
    })
  }

  // Aggregate-safe rejection record: event and reason only, never the body, signature or address.
  const auditRejection = async (c: Context, reason: string): Promise<void> => {
    try {
      const event = (c.req.header('x-github-event') ?? '')
        .replace(CONTROL_AND_BIDI, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 64)
      await insertAuditEvent(db, {
        accountId: null,
        kind: 'github_webhook_rejected',
        detail: { event, reason }
      })
    } catch (error) {
      logger.warn('github webhook rejection audit failed', errorFields(error))
    }
  }

  // Unsigned and oversized requests are counted and logged only; they never reach the audit table.
  const reject = async (
    c: Context,
    reason: string,
    status: 401 | 413 | 429 | 503,
    audit = false
  ): Promise<Response> => {
    counters.hit(reason)
    logRejection(reason)
    if (audit) await auditRejection(c, reason)
    return c.json({ error: reason }, status)
  }

  const tooLarge = (c: Context): Promise<Response> => reject(c, 'payload_too_large', 413)

  router.use('/webhooks/github', async (c, next) => {
    const retryAfterMs = limiter.take(clientIp(c) ?? 'unknown')
    if (retryAfterMs === 0) {
      await next()
      return
    }
    c.header('Retry-After', String(Math.max(1, Math.ceil(retryAfterMs / 1_000))))
    return reject(c, 'rate_limited', 429)
  })

  router.post(
    '/webhooks/github',
    bodyLimit({ maxSize: GITHUB_WEBHOOK_MAX_BYTES, onError: tooLarge }),
    async (c) => {
      const declared = c.req.header('content-length')
      if (declared !== undefined && Number(declared) > GITHUB_WEBHOOK_MAX_BYTES) {
        return tooLarge(c)
      }
      if (activeBodies >= maxConcurrentBodies) {
        c.header('Retry-After', '1')
        return reject(c, 'busy', 503)
      }
      activeBodies += 1
      const raw = await (async (): Promise<Buffer> => {
        try {
          // The raw bytes, before any parse: the signature covers exactly what GitHub sent.
          return Buffer.from(await c.req.arrayBuffer())
        } finally {
          activeBodies -= 1
        }
      })()
      if (raw.byteLength > GITHUB_WEBHOOK_MAX_BYTES) return tooLarge(c)
      if (!verifyGitHubSignature(secret, raw, c.req.header('x-hub-signature-256'))) {
        return reject(c, 'invalid_signature', 401)
      }

      let payload: unknown
      try {
        payload = JSON.parse(raw.toString('utf8'))
      } catch {
        counters.hit('invalid_payload')
        await auditRejection(c, 'invalid_payload')
        return c.json({ error: 'invalid_payload' }, 400)
      }

      const githubEvent = c.req.header('x-github-event') ?? ''
      const deliveryId = c.req.header('x-github-delivery') ?? null

      if (githubEvent === 'ping') {
        counters.hit('ping')
        return c.body(null, 204)
      }

      if (githubEvent === 'installation' || githubEvent === 'installation_repositories') {
        const parsed = InstallationLifecycleSchema.safeParse(payload)
        if (!parsed.success) {
          counters.hit('invalid_payload')
          await auditRejection(c, 'invalid_payload')
          return c.json({ error: 'invalid_payload' }, 400)
        }
        const outcome = await applyInstallationLifecycle(db, {
          event: githubEvent,
          payload: parsed.data,
          deliveryId
        })
        counters.hit(outcome === 'applied' ? 'lifecycle' : `lifecycle_${outcome}`)
        return c.body(null, 204)
      }

      const normalized = normalizeGitHubEvent(githubEvent, payload, now())
      if (normalized.kind !== 'event') {
        counters.hit(`unsupported_${normalized.reason}`)
        return c.body(null, 204)
      }
      const event = normalized.event

      const installation = await resolveInstallation(db, event.installationId)
      if (installation.kind !== 'known') {
        counters.hit(`${installation.kind}_installation`)
        await auditRejection(c, `${installation.kind}_installation`)
        return c.body(null, 204)
      }

      const appBotUserId = await appBot.resolve()
      if (appBotUserId === null) {
        // Without the App's own id the matcher cannot tell the App's events from a person's; 503
        // lets GitHub retry instead of acknowledging an event that is then lost.
        counters.hit('app_bot_unresolved')
        await auditRejection(c, 'app_bot_unresolved')
        logger.warn('github webhook retry: App bot account unresolved', {
          event: event.githubEvent,
          installationId: event.installationId
        })
        return c.json({ error: 'retry' }, 503)
      }

      try {
        const outcome = await ingestGitHubEvent(
          {
            db,
            logger,
            appBotUserId,
            ...(deps.enqueue === undefined ? {} : { enqueue: deps.enqueue }),
            now
          },
          {
            accounts: installation.accounts,
            event,
            deliveryId
          }
        )
        counters.hit(outcome)
        logger.info('github webhook', {
          event: event.githubEvent,
          action: event.action,
          installationId: event.installationId,
          repoId: event.repoId,
          outcome
        })
        return c.body(null, 204)
      } catch (error) {
        counters.hit('enqueue_failed')
        logger.error('github webhook ingest failed', {
          event: event.githubEvent,
          action: event.action,
          installationId: event.installationId,
          repoId: event.repoId,
          ...errorFields(error)
        })
        // Rolled back with the deliveries: GitHub's retry is the first one that can enqueue.
        return c.json({ error: 'retry' }, 503)
      }
    }
  )

  return router
}
