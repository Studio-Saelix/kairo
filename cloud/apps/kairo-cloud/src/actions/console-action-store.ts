import { createHash, randomUUID } from 'node:crypto'
import {
  CONNECTOR_LIMITS,
  CONSOLE_ACTION_GROUPS,
  CONSOLE_GROUP_FEATURES,
  CONSOLE_REFUSALS,
  CONSOLE_SOURCE,
  ConsoleActionSchema,
  type ConsoleAction,
  type ConsoleActionName
} from '@orca-cloud/connector-contract'
import { openSecretText, sealSecret, SecretBoxError } from '../auth/secret-box.js'
import { enqueueDeliveryIn, type EnqueueResult } from '../connector/connector-queue.js'
import type { Queryable } from '../db/pool.js'
import { insertAuditEvent } from '../identity/identity-store.js'
import { tellConsole } from '../work/work-store.js'

export const CONSOLE_ACTION_KIND = 'console_action'
export const CONSOLE_ACTION_LIMIT = 100

// These still make sense hours later. Anything else would start or change something by surprise.
const WAITS_A_DAY: ReadonlySet<ConsoleActionName> = new Set([
  'bot.message',
  'bot.pause',
  'bot.update',
  'question.answer',
  'automation.pause'
])
// Only the newest choice counts, so it takes the place of one that the host hasn't collected.
const REPLACES_ITSELF: ReadonlySet<ConsoleActionName> = new Set(['bot.pause', 'automation.pause'])

type HostKey = Readonly<{ accountId: string; machineId: string }>

export function targetOf(action: ConsoleAction): string {
  if ('automationId' in action) {
    return action.automationId
  }
  if ('workId' in action) {
    return action.workId
  }
  if ('tool' in action) {
    return action.tool
  }
  return action.do === 'question.answer' ? action.itemId : action.botId
}

export const newActionId = (): string => randomUUID()

/** `id` is the caller's, so it can wait for the answer before the host can possibly give one. */
export async function queueConsoleAction(
  tx: Queryable,
  key: Buffer,
  input: HostKey & Readonly<{ id: string; requestId: string; action: ConsoleAction; now: number }>
): Promise<EnqueueResult> {
  const { accountId, machineId, id, action } = input
  const target = targetOf(action)
  const isHeld = WAITS_A_DAY.has(action.do)
  // One order for each bot or automation. What expires soon goes on its own, so it never holds up the rest.
  const lane = isHeld ? `${action.do}:${target}` : id
  const externalId = createHash('sha256').update(lane).digest('hex')
  if (REPLACES_ITSELF.has(action.do)) {
    await dropConsoleActions(tx, { accountId, machineId }, 'replaced', { externalId })
  }
  const queued = await enqueueDeliveryIn(tx, {
    accountId,
    machineId,
    delivery: {
      id,
      conversation: { source: CONSOLE_SOURCE, externalId },
      payload: {
        kind: CONSOLE_ACTION_KIND,
        do: action.do,
        target,
        group: CONSOLE_ACTION_GROUPS[action.do],
        sealed: sealSecret(key, JSON.stringify(action)).toString('base64')
      },
      dedupeKey: `${CONSOLE_SOURCE}:${input.requestId}`,
      expiresAt:
        input.now + (isHeld ? CONNECTOR_LIMITS.requestWaitMs : CONNECTOR_LIMITS.deliveryTtlMs)
    }
  })
  if (queued.kind === 'enqueued') {
    await insertAuditEvent(tx, {
      accountId,
      machineId,
      kind: `console_action.${action.do}`,
      detail: { deliveryId: id, target }
    })
    await tellConsole(tx, accountId)
  }
  return queued
}

/** A queued action as the host reads it, or null when it was sealed with a key that was replaced since. */
export function openConsoleAction(
  key: Buffer,
  payload: Record<string, unknown>
): ConsoleAction | null {
  try {
    const opened = openSecretText(key, Buffer.from(String(payload.sealed), 'base64'))
    return ConsoleActionSchema.parse(JSON.parse(opened))
  } catch (caught) {
    if (caught instanceof SecretBoxError) {
      return null
    }
    throw caught
  }
}

/** The groups a host takes now, as its hello says them. */
export function consoleGroupsOf(features: readonly string[]): string[] {
  return Object.entries(CONSOLE_GROUP_FEATURES).flatMap(([group, feature]) =>
    features.includes(feature) ? [group] : []
  )
}

/** Takes back what a host hasn't collected, or was handed and never confirmed. */
export async function dropConsoleActions(
  tx: Queryable,
  { accountId, machineId }: HostKey,
  reason: 'switched_off' | 'revoked' | 'replaced',
  only: Readonly<{ externalId?: string; exceptGroups?: readonly string[] }> = {}
): Promise<void> {
  const dropped = await tx.query(
    `UPDATE deliveries
        SET state = 'expired', settled_at = now(), lease_until = NULL,
            payload = payload - 'sealed', result = jsonb_build_object('refused', $3::text)
      WHERE account_id = $1 AND machine_id = $2 AND kind = '${CONSOLE_ACTION_KIND}' AND state = 'queued'
        AND ($4::text IS NULL OR conversation_key = $4)
        AND NOT payload->>'group' = ANY ($5::text[])
      RETURNING id`,
    [
      accountId,
      machineId,
      reason,
      only.externalId === undefined ? null : `${CONSOLE_SOURCE}:${only.externalId}`,
      only.exceptGroups ?? []
    ]
  )
  if (dropped.rows.length > 0) {
    await tellConsole(tx, accountId)
  }
}

export type ConsoleActionState =
  | 'waiting'
  | 'sent'
  | 'done'
  | 'refused'
  | 'expired'
  | 'replaced'
  | 'unknown'

export type ConsoleActionRow = Readonly<{
  id: string
  machineId: string
  do: ConsoleActionName
  target: string
  state: ConsoleActionState
  // One of CONSOLE_REFUSALS, or 'revoked'.
  reason: string | null
  createdAt: Date
  expiresAt: Date
  settledAt: Date | null
}>

const REFUSALS: ReadonlySet<string> = new Set(CONSOLE_REFUSALS)

/** A host's own words for a refusal are never stored, only which of the known ones it was. */
export const knownRefusal = (reason: unknown): string =>
  typeof reason === 'string' && REFUSALS.has(reason) ? reason : 'failed'

const SELECT_ACTIONS = `SELECT id, machine_id, payload->>'do' AS action, payload->>'target' AS target,
       state, result, created_at, expires_at, settled_at,
       lease_until > now() AS leased, expires_at < now() AS late
  FROM deliveries`

function stateOf(row: Record<string, unknown>): Pick<ConsoleActionRow, 'state' | 'reason'> {
  const result = (row.result ?? {}) as { outcome?: string; reason?: string; refused?: string }
  if (result.refused === 'replaced') {
    return { state: 'replaced', reason: null }
  }
  if (result.refused !== undefined) {
    return { state: 'refused', reason: result.refused === 'revoked' ? 'revoked' : 'switched_off' }
  }
  if (row.state === 'done') {
    switch (result.outcome) {
      case 'accepted':
        return { state: 'done', reason: null }
      case 'expired':
        return { state: 'expired', reason: null }
      case 'refused':
        return { state: 'refused', reason: knownRefusal(result.reason) }
      default:
        return { state: 'unknown', reason: null }
    }
  }
  // The sweep comes every ten minutes; until then a late row already reads as what it is.
  if (row.state === 'expired' || row.late === true) {
    return { state: 'expired', reason: null }
  }
  return { state: row.leased === true ? 'sent' : 'waiting', reason: null }
}

const actionRow = (row: Record<string, unknown>): ConsoleActionRow => ({
  id: String(row.id),
  machineId: String(row.machine_id),
  do: row.action as ConsoleActionName,
  target: String(row.target),
  ...stateOf(row),
  createdAt: row.created_at as Date,
  expiresAt: row.expires_at as Date,
  settledAt: (row.settled_at as Date | null) ?? null
})

export async function listConsoleActions(
  db: Queryable,
  accountId: string
): Promise<ConsoleActionRow[]> {
  const result = await db.query(
    `${SELECT_ACTIONS}
      WHERE account_id = $1 AND kind = '${CONSOLE_ACTION_KIND}'
        AND payload->>'do' NOT LIKE '%.open'
      ORDER BY created_at DESC LIMIT $2`,
    [accountId, CONSOLE_ACTION_LIMIT]
  )
  return result.rows.map(actionRow)
}

export async function findConsoleAction(
  db: Queryable,
  accountId: string,
  machineId: string,
  by: Readonly<{ id: string } | { requestId: string }>
): Promise<ConsoleActionRow | null> {
  const result = await db.query(
    `${SELECT_ACTIONS}
      WHERE account_id = $1 AND machine_id = $2 AND kind = '${CONSOLE_ACTION_KIND}'
        AND ${'id' in by ? 'id = $3::uuid' : 'dedupe_key = $3'}`,
    [accountId, machineId, 'id' in by ? by.id : `${CONSOLE_SOURCE}:${by.requestId}`]
  )
  return result.rows[0] ? actionRow(result.rows[0]) : null
}
