import { ARTIFACT_LIMITS } from '../artifacts/artifact-limits.js'
import { DELIVERY_GRACE_MS } from '../connector/connector-queue.js'
import type { Queryable } from '../db/pool.js'
import type { Readiness } from '../db/readiness.js'
import { errorFields, type Logger } from '../logger.js'
import type { WebhookCounters } from '../webhooks/webhook-counters.js'

function age(seconds: unknown): number | null {
  return seconds == null ? null : Math.max(0, Number(seconds))
}

async function readStatusTotals(db: Queryable) {
  const {
    rows: [row]
  } = await db.query(
    `WITH queued AS (
       SELECT lease_until, expires_at,
              row_number() OVER conversation AS position,
              lead(seq) OVER conversation AS next_seq
         FROM deliveries WHERE state = 'queued'
         WINDOW conversation AS (PARTITION BY account_id, machine_id, conversation_key ORDER BY seq)
     ), hosts AS (
       SELECT hello_received_at, last_poll_at
         FROM connector_hosts
         JOIN machines USING (account_id, machine_id)
         JOIN accounts ON accounts.id = machines.account_id
        WHERE machines.revoked_at IS NULL AND accounts.disabled_at IS NULL
     )
     SELECT queue_totals.*, host_totals.*, artifact_totals.*,
            (SELECT count(*) FROM queued
              WHERE position = 1 AND next_seq IS NOT NULL
                AND (lease_until >= now() OR expires_at <= now() - $1 * interval '1 millisecond')
            ) AS blocked,
            (SELECT received_at FROM webhook_deliveries
              WHERE provider = 'github' AND outcome IN ('enqueued', 'ignored', 'delivery_duplicate', 'applied')
              ORDER BY received_at DESC LIMIT 1
            ) AS last_accepted_at
       FROM (
         SELECT count(*) FILTER (WHERE state = 'queued') AS queued,
                count(*) FILTER (WHERE state = 'received') AS received,
                count(*) FILTER (WHERE state = 'done') AS done,
                count(*) FILTER (WHERE state = 'expired') AS expired,
                extract(epoch FROM now() - min(created_at) FILTER (WHERE state = 'queued')) AS oldest_queued
           FROM deliveries
       ) AS queue_totals
       CROSS JOIN (
         SELECT count(*) AS hosts,
                count(*) FILTER (WHERE last_poll_at > now() - interval '5 minutes') AS polling,
                extract(epoch FROM now() - max(hello_received_at)) AS newest_hello,
                extract(epoch FROM now() - min(last_poll_at)) AS oldest_poll
           FROM hosts
       ) AS host_totals
       CROSS JOIN (
         SELECT count(*) AS artifacts, coalesce(sum(byte_size), 0) AS artifact_bytes
           FROM artifacts
          WHERE deleted_at IS NULL AND expires_at > now() - $2 * interval '1 millisecond'
       ) AS artifact_totals`,
    [DELIVERY_GRACE_MS, ARTIFACT_LIMITS.sweepGraceMs]
  )
  if (!row) {
    throw new Error('monitoring totals missing')
  }
  return {
    queue: {
      queued: Number(row.queued),
      received: Number(row.received),
      done: Number(row.done),
      expired: Number(row.expired),
      oldestQueuedSeconds: age(row.oldest_queued),
      blockedConversations: Number(row.blocked)
    },
    hosts: {
      total: Number(row.hosts),
      polling: Number(row.polling),
      newestHelloSeconds: age(row.newest_hello),
      oldestPollSeconds: age(row.oldest_poll)
    },
    artifacts: { count: Number(row.artifacts), bytes: Number(row.artifact_bytes) },
    lastAcceptedAt: row.last_accepted_at instanceof Date ? row.last_accepted_at.toISOString() : null
  }
}

export async function readCloudStatus(
  db: Queryable,
  readiness: Readiness,
  counters: WebhookCounters,
  version: string,
  logger: Logger
) {
  const totals = readiness.ready
    ? await readStatusTotals(db).catch((error: unknown) => {
        logger.warn('monitoring totals unavailable', errorFields(error))
        return null
      })
    : null
  const webhooks = counters.health()
  const persistedLastAccepted = totals?.lastAcceptedAt ?? null
  return {
    ready: totals !== null,
    migrationVersion: readiness.current ?? null,
    queue: totals?.queue ?? null,
    webhooks: {
      ...webhooks,
      lastAcceptedAt:
        webhooks.lastAcceptedAt === null ||
        (persistedLastAccepted !== null && persistedLastAccepted > webhooks.lastAcceptedAt)
          ? persistedLastAccepted
          : webhooks.lastAcceptedAt
    },
    hosts: totals?.hosts ?? null,
    artifacts: totals?.artifacts ?? null,
    uptimeSeconds: process.uptime(),
    version
  }
}

export type CloudStatus = Awaited<ReturnType<typeof readCloudStatus>>
