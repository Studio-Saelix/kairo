import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { Database } from '../db/pool.js'
import type { enqueueDeliveryIn } from '../connector/connector-queue.js'
import { loadAppBotUserId } from '../github/github-store.js'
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
  now?: () => number
}>

export function createGitHubWebhookRoutes(deps: GitHubWebhookDeps): Hono {
  const { db, logger, secret } = deps
  const counters = deps.counters ?? createWebhookCounters()
  const now = deps.now ?? (() => Date.now())
  const router = new Hono()

  const reject = (c: Context, reason: string, status: 401 | 413): Response => {
    counters.hit(reason)
    logger.info('github webhook rejected', {
      reason,
      count: counters.snapshot()[reason]
    })
    return c.json({ error: reason }, status)
  }

  const tooLarge = (c: Context): Response => reject(c, 'payload_too_large', 413)

  router.post(
    '/webhooks/github',
    bodyLimit({ maxSize: GITHUB_WEBHOOK_MAX_BYTES, onError: tooLarge }),
    async (c) => {
      const declared = c.req.header('content-length')
      if (declared !== undefined && Number(declared) > GITHUB_WEBHOOK_MAX_BYTES) {
        return tooLarge(c)
      }
      // The raw bytes, before any parse: the signature covers exactly what GitHub sent.
      const raw = Buffer.from(await c.req.arrayBuffer())
      if (raw.byteLength > GITHUB_WEBHOOK_MAX_BYTES) return tooLarge(c)
      if (!verifyGitHubSignature(secret, raw, c.req.header('x-hub-signature-256'))) {
        return reject(c, 'invalid_signature', 401)
      }

      let payload: unknown
      try {
        payload = JSON.parse(raw.toString('utf8'))
      } catch {
        counters.hit('invalid_payload')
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
          return c.json({ error: 'invalid_payload' }, 400)
        }
        const touched = await applyInstallationLifecycle(db, {
          event: githubEvent,
          payload: parsed.data
        })
        counters.hit(touched ? 'lifecycle' : 'lifecycle_unknown')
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
        return c.body(null, 204)
      }

      const appBotUserId = await loadAppBotUserId(db)
      if (appBotUserId === null) {
        // No App bot account means the matcher's self-trigger guard cannot be applied; matching
        // would be unsafe, and GitHub retries cannot resolve it. Drop with a counter.
        counters.hit('app_bot_unresolved')
        logger.warn('github webhook dropped: App bot account unresolved', {
          event: event.githubEvent,
          installationId: event.installationId
        })
        return c.body(null, 204)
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
