import { randomUUID } from 'node:crypto'
import {
  CONNECTOR_LIMITS,
  CONNECTOR_PLACE_SOURCES,
  CONSOLE_GROUP_FEATURES,
  CONSOLE_SOURCE
} from '@orca-cloud/connector-contract'
import type { ConnectorInboxConversation } from '@orca-cloud/connector-contract'
import { insertAuditEvent } from '../identity/identity-store.js'
import type { Database, Queryable } from '../db/pool.js'
import type { Logger } from '../logger.js'
import { tellConsole } from '../work/work-store.js'

export const DELIVERY_LEASE_MS = CONNECTOR_LIMITS.leaseMs
export const DELIVERY_GRACE_MS = CONNECTOR_LIMITS.leasedExpiryGraceMs
export const MAX_OPEN_DELIVERIES_PER_MACHINE = 1_000
export const MAX_DELIVERY_STORAGE_BYTES = 64 * 1024 * 1024
export const triggerExpiresAt = (graceMinutes: number, now: number = Date.now()): number =>
  now + Math.min(Math.max(0, Math.trunc(graceMinutes)) * 60_000, CONNECTOR_LIMITS.maxTriggerWaitMs)
const OPEN_STATES = "('queued', 'received')"
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const PLACE_SOURCES: readonly string[] = CONNECTOR_PLACE_SOURCES

export type NewDelivery = Readonly<{
  // The caller's own id for it, when it has to know one before the row exists.
  id?: string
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

export type EnqueueResult =
  | { kind: 'enqueued'; id: string; seq: number }
  | { kind: 'duplicate' }
  | { kind: 'full'; queued: number; bytes: number }
  | { kind: 'refused'; reason: 'no_hello' | CapabilityRefusal }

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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const stringList = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []

const kindOf = (payload: Record<string, unknown>): string | undefined =>
  typeof payload.kind === 'string' ? payload.kind : undefined

type CapabilityRefusal = 'source' | 'trigger' | 'switched_off'

type Capabilities = Readonly<{ sources: readonly string[]; features: readonly string[] }>

const capabilitiesOf = (hello: unknown): Capabilities => {
  const stored = isRecord(hello) ? hello : {}
  return { sources: stringList(stored.sources), features: stringList(stored.features) }
}

// The hello is the machine's promise: it takes a trigger and a place source only when it listed one.
const capabilityRefusal = (
  capabilities: Capabilities,
  payload: Record<string, unknown>,
  source: string | undefined
): CapabilityRefusal | null => {
  const kind = kindOf(payload)
  if (source === CONSOLE_SOURCE) {
    const feature = Object.entries(CONSOLE_GROUP_FEATURES).find(
      ([group]) => group === payload.group
    )?.[1]
    return feature !== undefined && capabilities.features.includes(feature) ? null : 'switched_off'
  }
  if (kind === 'trigger' && !capabilities.features.includes('trigger')) {
    return 'trigger'
  }
  if (
    source !== undefined &&
    PLACE_SOURCES.includes(source) &&
    !capabilities.sources.includes(source)
  ) {
    return 'source'
  }
  return null
}

const sourceOf = (conversation: unknown): string | undefined =>
  isRecord(conversation) && typeof conversation.source === 'string'
    ? conversation.source
    : undefined

const expireUnsupported = async (
  tx: Queryable,
  input: Readonly<{
    accountId: string
    machineId: string
    ids: readonly string[]
    reason: string
  }>
): Promise<void> => {
  if (input.ids.length === 0) {
    return
  }
  const updated = await tx.query(
    `UPDATE deliveries
        SET state = 'expired', settled_at = now(), lease_until = NULL, result = $4::jsonb,
            payload = payload - 'sealed'
      WHERE account_id = $1 AND machine_id = $2 AND id = ANY($3::uuid[]) AND state = 'queued'
      RETURNING id`,
    [
      input.accountId,
      input.machineId,
      input.ids,
      JSON.stringify({ refused: input.reason === 'switched_off' ? input.reason : 'unsupported' })
    ]
  )
  for (const row of updated.rows) {
    await insertAuditEvent(tx, {
      accountId: input.accountId,
      machineId: input.machineId,
      kind: 'connector_delivery_settled',
      detail: { deliveryId: String(row.id), outcome: 'unsupported', reason: input.reason }
    })
  }
}

export async function enqueueDelivery(
  db: Database,
  input: {
    accountId: string
    machineId: string
    delivery: NewDelivery
    logger?: Logger
  }
): Promise<EnqueueResult> {
  return await db.withTransaction(async (tx) => enqueueDeliveryIn(tx, input))
}

// The same enqueue on a transaction the caller already holds, so a webhook can persist its dedupe
// row and its deliveries together.
export async function enqueueDeliveryIn(
  tx: Queryable,
  input: {
    accountId: string
    machineId: string
    delivery: NewDelivery
    logger?: Logger
  }
): Promise<EnqueueResult> {
  const { accountId, machineId, delivery } = input
  const key = conversationKey(delivery.conversation)
  // Serializes seq allocation for one conversation without holding a connection across a wait.
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `${accountId}:${machineId}:${key}`
  ])

  const host = await tx.query(
    'SELECT hello FROM connector_hosts WHERE account_id = $1 AND machine_id = $2',
    [accountId, machineId]
  )
  const hello = host.rows[0]?.hello
  if (hello === undefined) {
    return { kind: 'refused' as const, reason: 'no_hello' as const }
  }
  const refusal = capabilityRefusal(
    capabilitiesOf(hello),
    delivery.payload,
    delivery.conversation.source
  )
  if (refusal !== null) {
    return { kind: 'refused' as const, reason: refusal }
  }

  // The fast duplicate path also keeps a duplicate from being reported as full.
  const duplicate = await tx.query(
    `SELECT 1 FROM deliveries WHERE account_id = $1 AND machine_id = $2 AND dedupe_key = $3`,
    [accountId, machineId, delivery.dedupeKey]
  )
  if (duplicate.rows.length > 0) {
    return { kind: 'duplicate' as const }
  }

  const capacity = await tx.query(
    `SELECT count(*)::int AS queued,
            COALESCE(sum(pg_column_size(payload)), 0)::bigint AS bytes
       FROM deliveries
      WHERE account_id = $1 AND machine_id = $2 AND state IN ${OPEN_STATES}
        AND expires_at > now() - ($3::bigint * interval '1 millisecond')`,
    [accountId, machineId, DELIVERY_GRACE_MS]
  )
  const queued = asNumber(capacity.rows[0]?.queued)
  const bytes = asNumber(capacity.rows[0]?.bytes)
  if (queued >= MAX_OPEN_DELIVERIES_PER_MACHINE || bytes >= MAX_DELIVERY_STORAGE_BYTES) {
    input.logger?.warn('connector enqueue rejected: capacity', {
      accountId,
      machineId,
      queued,
      bytes
    })
    return { kind: 'full' as const, queued, bytes }
  }

  const next = await tx.query(
    `SELECT COALESCE(max(seq), 0) + 1 AS seq
       FROM deliveries
      WHERE account_id = $1 AND machine_id = $2 AND conversation_key = $3`,
    [accountId, machineId, key]
  )
  const seq = asNumber(next.rows[0]?.seq)
  const id = delivery.id ?? randomUUID()
  const inserted = await tx.query(
    `INSERT INTO deliveries
       (id, account_id, machine_id, conversation_key, seq, kind, dedupe_key, payload, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
     ON CONFLICT (account_id, machine_id, dedupe_key) DO NOTHING
     RETURNING id, seq`,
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
  const row = inserted.rows[0]
  if (!row) {
    return { kind: 'duplicate' as const }
  }
  await tx.query('SELECT pg_notify($1, $2)', ['kairo_delivery', `${accountId}:${machineId}`])
  return { kind: 'enqueued' as const, id: String(row.id), seq: asNumber(row.seq) }
}

export async function leaseDeliveries(
  db: Database,
  input: {
    accountId: string
    machineId: string
    helloRev: number
    limit?: number
    // A held poll rewrites last_poll_at once, not on every safety recheck.
    markPoll?: boolean
  }
): Promise<LeaseResult> {
  const { accountId, machineId, helloRev } = input
  const limit = Math.min(
    input.limit ?? CONNECTOR_LIMITS.maxDeliveriesPerPoll,
    CONNECTOR_LIMITS.maxDeliveriesPerPoll
  )
  const markPoll = input.markPoll ?? true
  return await db.withTransaction(async (tx) => {
    const host = await tx.query(
      `SELECT hello_rev, hello,
              (last_poll_at IS NULL OR last_poll_at < hello_received_at) AS first
         FROM connector_hosts
        WHERE account_id = $1 AND machine_id = $2
        FOR UPDATE`,
      [accountId, machineId]
    )
    const row = host.rows[0]
    if (!row) {
      return { kind: 'no_hello' }
    }
    if (asNumber(row.hello_rev) !== helloRev) {
      return { kind: 'stale' }
    }
    const first = row.first === true
    if (markPoll) {
      await tx.query(
        'UPDATE connector_hosts SET last_poll_at = now() WHERE account_id = $1 AND machine_id = $2',
        [accountId, machineId]
      )
    }

    // The head is the lowest queued seq in the conversation. A received row releases the next one;
    // a leased or expired head leaves the conversation with nothing to hand out.
    const leased = await tx.query(
      `WITH heads AS (
         SELECT DISTINCT ON (conversation_key)
                id, conversation_key, seq, created_at, lease_until, expires_at
           FROM deliveries
          WHERE account_id = $1 AND machine_id = $2 AND state = 'queued'
          ORDER BY conversation_key, seq
       ),
       candidates AS (
         SELECT id, created_at, conversation_key, seq
           FROM heads
          WHERE (lease_until IS NULL OR lease_until < now())
            AND expires_at > now() - ($5::bigint * interval '1 millisecond')
       ),
       picked AS (
         SELECT id FROM candidates ORDER BY created_at, conversation_key, seq LIMIT $3
       )
       UPDATE deliveries d
          SET lease_until = now() + ($4::bigint * interval '1 millisecond')
         FROM picked p
        WHERE d.id = p.id
          AND d.state = 'queued'
          AND (d.lease_until IS NULL OR d.lease_until < now())
          AND d.expires_at > now() - ($5::bigint * interval '1 millisecond')
        RETURNING d.id, d.seq, d.payload, d.expires_at`,
      [accountId, machineId, limit, DELIVERY_LEASE_MS, DELIVERY_GRACE_MS]
    )

    const capabilities = capabilitiesOf(row.hello)
    const deliveries: QueuedDelivery[] = []
    const refused = new Map<string, string[]>()
    for (const delivery of leased.rows) {
      const payload = (delivery.payload ?? {}) as Record<string, unknown>
      const reason = capabilityRefusal(capabilities, payload, sourceOf(payload.conversation))
      if (reason !== null) {
        const ids = refused.get(reason) ?? []
        ids.push(String(delivery.id))
        refused.set(reason, ids)
        continue
      }
      deliveries.push({
        id: String(delivery.id),
        seq: asNumber(delivery.seq),
        payload,
        expiresAt: new Date(String(delivery.expires_at))
      })
    }
    for (const [reason, ids] of refused) {
      await expireUnsupported(tx, { accountId, machineId, ids, reason })
    }
    return { kind: 'ok', first, deliveries }
  })
}

export async function releaseDeliveryLeases(
  db: Queryable,
  input: { accountId: string; machineId: string; ids: readonly string[] }
): Promise<number> {
  if (input.ids.length === 0) {
    return 0
  }
  const released = await db.query(
    `UPDATE deliveries
        SET lease_until = NULL
      WHERE account_id = $1 AND machine_id = $2 AND id = ANY($3::uuid[]) AND state = 'queued'
      RETURNING id`,
    [input.accountId, input.machineId, input.ids]
  )
  return released.rows.length
}

export async function settleUnsupportedDeliveries(
  db: Database,
  input: { accountId: string; machineId: string; ids: readonly string[]; reason: string }
): Promise<void> {
  if (input.ids.length === 0) {
    return
  }
  await db.withTransaction(async (tx) => {
    await expireUnsupported(tx, input)
  })
}

export async function listUnsettled(
  db: Queryable,
  input: { accountId: string; machineId: string }
): Promise<{ deliveryId: string; conversation: ConnectorInboxConversation }[]> {
  const result = await db.query(
    `SELECT id, payload->'conversation' AS conversation
       FROM deliveries
      WHERE account_id = $1 AND machine_id = $2 AND state = 'received'
      ORDER BY created_at, seq`,
    [input.accountId, input.machineId]
  )
  return result.rows.flatMap((row) => {
    const conversation = row.conversation
    if (typeof conversation !== 'object' || conversation === null) {
      return []
    }
    const { source, externalId } = conversation as { source?: unknown; externalId?: unknown }
    if (typeof source !== 'string' || typeof externalId !== 'string') {
      return []
    }
    return [
      {
        deliveryId: String(row.id),
        conversation: { source, externalId } as ConnectorInboxConversation
      }
    ]
  })
}

export async function settleAcks(
  tx: Queryable,
  input: { accountId: string; machineId: string; acks: readonly Ack[] }
): Promise<{ deliveryId: string; outcome: string }[]> {
  const settled: { deliveryId: string; outcome: string }[] = []
  for (const ack of input.acks) {
    if (!UUID.test(ack.deliveryId)) {
      continue
    }
    if (ack.step === 'received') {
      // received is the release signal: it stops the lease and lets the conversation's next row out.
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
          SET state = 'done', result = $4::jsonb, settled_at = now(), lease_until = NULL,
              payload = payload - 'sealed'
        WHERE id = $3 AND account_id = $1 AND machine_id = $2
          AND state IN ('queued', 'received')
        RETURNING id, CASE WHEN kind = 'console_action' THEN payload->>'do' END AS action`,
      [input.accountId, input.machineId, ack.deliveryId, JSON.stringify(ack.result ?? {})]
    )
    if (updated.rows[0]) {
      const outcome =
        typeof ack.result === 'object' && ack.result !== null && 'outcome' in ack.result
          ? String((ack.result as { outcome: unknown }).outcome)
          : 'unknown'
      const action = updated.rows[0].action
      settled.push({ deliveryId: ack.deliveryId, outcome })
      await insertAuditEvent(tx, {
        accountId: input.accountId,
        machineId: input.machineId,
        kind:
          typeof action === 'string'
            ? `console_action_${outcome === 'accepted' ? 'done' : outcome}.${action}`
            : 'connector_delivery_settled',
        detail: { deliveryId: ack.deliveryId, outcome }
      })
      if (typeof action === 'string') {
        await tellConsole(tx, input.accountId)
      }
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
          SET state = 'expired', settled_at = now(), lease_until = NULL, payload = payload - 'sealed'
        WHERE state IN ${OPEN_STATES}
          AND expires_at + ($1::bigint * interval '1 millisecond') < now()`,
      [DELIVERY_GRACE_MS]
    )
    const pruned = await tx.query(
      "DELETE FROM deliveries WHERE settled_at IS NOT NULL AND settled_at < now() - interval '7 days'"
    )
    await tx.query('DELETE FROM host_key_nonces WHERE expires_at < now()')
    // Audit rows are pruned only by the owner-run maintenance one-shot; the app role has no path.
    const result = { expired: expired.rows.length, pruned: pruned.rows.length }
    if (result.expired > 0 || result.pruned > 0) {
      logger.info('connector maintenance', result)
    }
    return result
  })
}
