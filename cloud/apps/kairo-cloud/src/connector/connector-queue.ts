import { randomUUID } from 'node:crypto'
import { CONNECTOR_LIMITS } from '@orca-cloud/connector-contract'
import type { ConnectorInboxConversation } from '@orca-cloud/connector-contract'
import { insertAuditEvent } from '../identity/identity-store.js'
import type { Database, Queryable } from '../db/pool.js'
import type { Logger } from '../logger.js'

export const DELIVERY_LEASE_MS = CONNECTOR_LIMITS.leaseMs
export const DELIVERY_GRACE_MS = CONNECTOR_LIMITS.leasedExpiryGraceMs
export const MAX_OPEN_DELIVERIES_PER_MACHINE = 1_000
export const MAX_DELIVERY_STORAGE_BYTES = 64 * 1024 * 1024
export const triggerExpiresAt = (
  graceMinutes: number,
  now: number = Date.now()
): number => now + Math.min(Math.max(0, Math.trunc(graceMinutes)) * 60_000, CONNECTOR_LIMITS.maxTriggerWaitMs)
const OPEN_STATES = "('queued', 'received')"
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export type NewDelivery = Readonly<{
  conversation: ConnectorInboxConversation
  // The kind-specific fields the poll returns beside deliveryId, seq, expiresAt and conversation.
  payload: Record<string, unknown>
  dedupeKey: string
  expiresAt: number
}>

export type QueuedDelivery = Readonly<{
  id: string
  seq: number
  payload: Record<string, unknown>
  expiresAt: Date
}>

export type LeaseResult =
  | { kind: 'ok'; first: boolean; deliveries: QueuedDelivery[] }
  | { kind: 'no_hello' }
  | { kind: 'stale' }

export type Ack =
  | { deliveryId: string; step: 'received' }
  | { deliveryId: string; step: 'done'; result: unknown }

const conversationKey = (conversation: ConnectorInboxConversation): string =>
  `${conversation.source}:${conversation.externalId}`

const asNumber = (value: unknown): number => Number(value)

export async function enqueueDelivery(
  db: Database,
  input: { accountId: string; machineId: string; delivery: NewDelivery }
): Promise<{ id: string; seq: number } | null> {
  const { accountId, machineId, delivery } = input
  const key = conversationKey(delivery.conversation)
  return await db.withTransaction(async (tx) => {
    // Serializes seq allocation for one conversation without holding a connection across a wait.
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `${accountId}:${machineId}:${key}`
    ])

    const duplicate = await tx.query(
      `SELECT 1 FROM deliveries WHERE account_id = $1 AND machine_id = $2 AND dedupe_key = $3`,
      [accountId, machineId, delivery.dedupeKey]
    )
    if (duplicate.rows.length > 0) return null

    const capacity = await tx.query(
      `SELECT count(*)::int AS queued,
              COALESCE(sum(pg_column_size(payload)), 0)::bigint AS bytes
         FROM deliveries
        WHERE account_id = $1 AND machine_id = $2 AND state IN ${OPEN_STATES}`,
      [accountId, machineId]
    )
    const queued = asNumber(capacity.rows[0]?.queued)
    const bytes = asNumber(capacity.rows[0]?.bytes)
    if (queued >= MAX_OPEN_DELIVERIES_PER_MACHINE || bytes >= MAX_DELIVERY_STORAGE_BYTES) {
      return null
    }

    const next = await tx.query(
      `SELECT COALESCE(max(seq), 0) + 1 AS seq
         FROM deliveries
        WHERE account_id = $1 AND machine_id = $2 AND conversation_key = $3`,
      [accountId, machineId, key]
    )
    const seq = asNumber(next.rows[0]?.seq)
    const id = randomUUID()
    await tx.query(
      `INSERT INTO deliveries
         (id, account_id, machine_id, conversation_key, seq, kind, dedupe_key, payload, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
      [
        id,
        accountId,
        machineId,
        key,
        seq,
        String(delivery.payload.kind ?? 'unknown'),
        delivery.dedupeKey,
        JSON.stringify({ ...delivery.payload, conversation: delivery.conversation }),
        new Date(delivery.expiresAt)
      ]
    )
    await tx.query('SELECT pg_notify($1, $2)', [
      'kairo_delivery',
      `${accountId}:${machineId}`
    ])
    return { id, seq }
  })
}

export async function leaseDeliveries(
  db: Database,
  input: { accountId: string; machineId: string; helloRev: number; limit?: number }
): Promise<LeaseResult> {
  const { accountId, machineId, helloRev } = input
  const limit = Math.min(input.limit ?? CONNECTOR_LIMITS.maxDeliveriesPerPoll, CONNECTOR_LIMITS.maxDeliveriesPerPoll)
  return await db.withTransaction(async (tx) => {
    const host = await tx.query(
      `SELECT hello_rev,
              (last_poll_at IS NULL OR last_poll_at < hello_received_at) AS first
         FROM connector_hosts
        WHERE account_id = $1 AND machine_id = $2
        FOR UPDATE`,
      [accountId, machineId]
    )
    const row = host.rows[0]
    if (!row) return { kind: 'no_hello' }
    if (asNumber(row.hello_rev) !== helloRev) return { kind: 'stale' }
    const first = row.first === true
    await tx.query('UPDATE connector_hosts SET last_poll_at = now() WHERE account_id = $1 AND machine_id = $2', [
      accountId,
      machineId
    ])

    const leased = await tx.query(
      `WITH candidates AS (
         SELECT DISTINCT ON (conversation_key) id, conversation_key, seq, created_at
           FROM deliveries
          WHERE account_id = $1 AND machine_id = $2
            AND state = 'queued'
            AND (lease_until IS NULL OR lease_until < now())
            AND expires_at > now() - ($5::bigint * interval '1 millisecond')
          ORDER BY conversation_key, seq
       ),
       picked AS (
         SELECT id FROM candidates ORDER BY created_at, conversation_key, seq LIMIT $3
       )
       UPDATE deliveries d
          SET lease_until = now() + ($4::bigint * interval '1 millisecond')
         FROM picked p
        WHERE d.id = p.id
        RETURNING d.id, d.seq, d.payload, d.expires_at`,
      [accountId, machineId, limit, DELIVERY_LEASE_MS, DELIVERY_GRACE_MS]
    )
    return {
      kind: 'ok',
      first,
      deliveries: leased.rows.map((delivery) => ({
        id: String(delivery.id),
        seq: asNumber(delivery.seq),
        payload: (delivery.payload ?? {}) as Record<string, unknown>,
        expiresAt: new Date(String(delivery.expires_at))
      }))
    }
  })
}

export async function listUnsettled(
  db: Queryable,
  input: { accountId: string; machineId: string }
): Promise<Array<{ deliveryId: string; conversation: ConnectorInboxConversation }>> {
  const result = await db.query(
    `SELECT id, payload->'conversation' AS conversation
       FROM deliveries
      WHERE account_id = $1 AND machine_id = $2 AND state = 'received'
      ORDER BY created_at, seq`,
    [input.accountId, input.machineId]
  )
  return result.rows.flatMap((row) => {
    const conversation = row.conversation
    if (typeof conversation !== 'object' || conversation === null) return []
    const { source, externalId } = conversation as { source?: unknown; externalId?: unknown }
    if (typeof source !== 'string' || typeof externalId !== 'string') return []
    return [{ deliveryId: String(row.id), conversation: { source, externalId } as ConnectorInboxConversation }]
  })
}

export async function settleAcks(
  tx: Queryable,
  input: { accountId: string; machineId: string; acks: readonly Ack[] }
): Promise<Array<{ deliveryId: string; outcome: string }>> {
  const settled: Array<{ deliveryId: string; outcome: string }> = []
  for (const ack of input.acks) {
    if (!UUID.test(ack.deliveryId)) continue
    if (ack.step === 'received') {
      const updated = await tx.query(
        `UPDATE deliveries
            SET state = 'received', lease_until = NULL
          WHERE id = $3 AND account_id = $1 AND machine_id = $2
            AND state = 'queued' AND kind <> 'trigger'
          RETURNING id`,
        [input.accountId, input.machineId, ack.deliveryId]
      )
      if (updated.rows[0]) {
        await tx.query('SELECT pg_notify($1, $2)', [
          'kairo_delivery',
          `${input.accountId}:${input.machineId}`
        ])
      }
      continue
    }
    const updated = await tx.query(
      `UPDATE deliveries
          SET state = 'done', result = $4::jsonb, settled_at = now(), lease_until = NULL
        WHERE id = $3 AND account_id = $1 AND machine_id = $2
          AND state IN ('queued', 'received')
        RETURNING id`,
      [input.accountId, input.machineId, ack.deliveryId, JSON.stringify(ack.result ?? {})]
    )
    if (updated.rows[0]) {
      const outcome =
        typeof ack.result === 'object' && ack.result !== null && 'outcome' in ack.result
          ? String((ack.result as { outcome: unknown }).outcome)
          : 'unknown'
      settled.push({ deliveryId: ack.deliveryId, outcome })
      await insertAuditEvent(tx, {
        accountId: input.accountId,
        machineId: input.machineId,
        kind: 'connector_delivery_settled',
        detail: { deliveryId: ack.deliveryId, outcome }
      })
      await tx.query('SELECT pg_notify($1, $2)', [
        'kairo_delivery',
        `${input.accountId}:${input.machineId}`
      ])
    }
  }
  return settled
}

export type MaintenanceResult = Readonly<{ expired: number; pruned: number }>

export async function runConnectorMaintenance(
  db: Database,
  logger: Logger
): Promise<MaintenanceResult> {
  return await db.withTransaction(async (tx) => {
    const expired = await tx.query(
      `UPDATE deliveries
          SET state = 'expired', settled_at = now(), lease_until = NULL
        WHERE state IN ${OPEN_STATES}
          AND expires_at + ($1::bigint * interval '1 millisecond') < now()`,
      [DELIVERY_GRACE_MS]
    )
    const pruned = await tx.query(
      "DELETE FROM deliveries WHERE settled_at IS NOT NULL AND settled_at < now() - interval '7 days'"
    )
    await tx.query('DELETE FROM host_key_nonces WHERE expires_at < now()')
    await tx.query("DELETE FROM audit_events WHERE created_at < now() - interval '90 days'")
    const result = { expired: expired.rows.length, pruned: pruned.rows.length }
    if (result.expired > 0 || result.pruned > 0) {
      logger.info('connector maintenance', result)
    }
    return result
  })
}
