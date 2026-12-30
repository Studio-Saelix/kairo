import { setTimeout as delay } from 'node:timers/promises'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import {
  CONNECTOR_CONTRACT_VERSION,
  CONNECTOR_LIMITS,
  CONNECTOR_WORK_AUTOMATIONS,
  CONNECTOR_CHAT_PATH,
  CONNECTOR_WORK_PATH,
  ConsoleChatUpdateSchema,
  ConnectorAcksRequestSchema,
  ConnectorDeliverySchema,
  ConnectorEventsRequestSchema,
  ConnectorHelloRequestSchema,
  ConnectorPollRequestSchema,
  ConnectorReplyRequestSchema,
  WorkReportSchema
} from '@orca-cloud/connector-contract'
import type { ConnectorHelloRequest, ConsoleAnswer } from '@orca-cloud/connector-contract'
import { BearerError, verifyBearer, type BearerIdentity } from '../auth/jwt.js'
import type { SigningKeys } from '../auth/signing-keys.js'
import type { Config } from '../config.js'
import type { Database } from '../db/pool.js'
import { createGitHubHandlers } from '../github/github-service.js'
import type { GitHubApi } from '../github/github-api.js'
import { insertAuditEvent } from '../identity/identity-store.js'
import { errorFields, type Logger } from '../logger.js'
import { applyWorkReport } from '../work/work-store.js'
import type { ConsoleAnswers } from '../actions/console-answers.js'
import type { ConsoleChatRelay } from '../chats/console-chat-relay.js'
import {
  CONSOLE_ACTION_KIND,
  consoleGroupsOf,
  dropConsoleActions,
  knownRefusal,
  openConsoleAction
} from '../actions/console-action-store.js'
import {
  leaseDeliveries,
  listUnsettled,
  releaseDeliveryLeases,
  settleAcks,
  settleUnsupportedDeliveries,
  type Ack,
  type QueuedDelivery
} from './connector-queue.js'
import type { DeliveryNotifier } from './connector-notifier.js'
import { TokenBucket, type TokenBucketOptions } from './connector-throttle.js'

export const CONNECTOR_V1_FEATURES = ['triggers.own'] as const
const MAX_ACKS_PER_REQUEST = 200
const DEFAULT_HELLO_THROTTLE = { capacity: 10, refillPerMs: 1 / 1_000 } as const
const DEFAULT_POLL_THROTTLE = { capacity: 5, refillPerMs: 1 / 1_000 } as const
const DEFAULT_WORK_THROTTLE = { capacity: 20, refillPerMs: 1 / 1_000 } as const
// A host may follow a few chats at once, each about twice a second.
const CHAT_THROTTLE = { capacity: 60, refillPerMs: 20 / 1_000 } as const

type ConnectorVariables = { connector: BearerIdentity & { mid: string } }

type ConnectorDeps = Readonly<{
  db: Database
  logger: Logger
  keys: SigningKeys
  issuer: string
  notifier?: DeliveryNotifier
  pollHoldMs?: number
  recheckMs?: number
  // Aborted on SIGTERM after the notifier wakes its waiters, so a held poll returns before close().
  shutdown?: AbortSignal
  now?: () => number
  throttle?: { hello?: TokenBucketOptions; poll?: TokenBucketOptions }
  // Seals open questions and console actions at rest. Absent, neither is served.
  encryptionKey?: Buffer
  chats?: ConsoleChatRelay
  // Hands what a host answers to the console page that waits for it.
  consoleAnswers?: ConsoleAnswers
  // Absent when the deployment has no GitHub App; the routes then keep answering as unsupported.
  github?: Readonly<{
    config: Config['github']
    publicBaseUrl: string
    api?: GitHubApi
    fetch?: typeof fetch
    now?: () => number
  }>
}>

type HostState =
  | { kind: 'ok'; helloRev: number }
  | { kind: 'missing' }
  | { kind: 'stale' }
  | { kind: 'disabled' }
  | { kind: 'revoked' }

class InvalidRequest extends Error {
  override name = 'InvalidRequest'
}

class RequestTooLarge extends Error {
  override name = 'RequestTooLarge'
}

const asNumber = (value: unknown): number => Number(value)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const hostState = async (
  db: Database,
  accountId: string,
  machineId: string,
  helloRev?: number
): Promise<HostState> => {
  const result = await db.query(
    `SELECT a.disabled_at, m.revoked_at, h.hello_rev
       FROM accounts a
       JOIN machines m ON m.account_id = a.id AND m.machine_id = $2
       LEFT JOIN connector_hosts h ON h.account_id = a.id AND h.machine_id = m.machine_id
      WHERE a.id = $1`,
    [accountId, machineId]
  )
  const row = result.rows[0]
  if (!row) {
    return { kind: 'revoked' }
  }
  if (row.disabled_at !== null) {
    return { kind: 'disabled' }
  }
  if (row.revoked_at !== null) {
    return { kind: 'revoked' }
  }
  if (row.hello_rev === null) {
    return { kind: 'stale' }
  }
  const current = asNumber(row.hello_rev)
  if (helloRev !== undefined && current !== helloRev) {
    return { kind: 'stale' }
  }
  return { kind: 'ok', helloRev: current }
}

const deliveryOf = (row: QueuedDelivery, encryptionKey: Buffer | undefined): unknown => {
  const { conversation, kind } = row.payload
  const candidate = {
    ...(kind === CONSOLE_ACTION_KIND && encryptionKey !== undefined
      ? { kind, action: openConsoleAction(encryptionKey, row.payload) }
      : row.payload),
    deliveryId: row.id,
    seq: row.seq,
    expiresAt: row.expiresAt.getTime(),
    conversation
  }
  return ConnectorDeliverySchema.safeParse(candidate).success ? candidate : null
}

const readJson = async (c: Context): Promise<unknown> => {
  const declared = c.req.header('content-length')
  if (declared !== undefined && Number(declared) > CONNECTOR_LIMITS.maxRequestBytes) {
    throw new RequestTooLarge()
  }
  const text = await c.req.text()
  if (Buffer.byteLength(text, 'utf8') > CONNECTOR_LIMITS.maxRequestBytes) {
    throw new RequestTooLarge()
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new InvalidRequest()
  }
}

const replySettlement = (body: unknown): Record<string, unknown> | null => {
  if (!isRecord(body)) {
    throw new InvalidRequest()
  }
  const deliveryIds = Array.isArray(body.deliveryIds)
    ? body.deliveryIds
        .filter((id): id is string => typeof id === 'string')
        .slice(0, MAX_ACKS_PER_REQUEST)
    : []
  const deliveryId =
    typeof body.answerDeliveryId === 'string'
      ? body.answerDeliveryId
      : typeof body.deliveryId === 'string'
        ? body.deliveryId
        : undefined
  const outcome = typeof body.outcome === 'string' ? body.outcome.slice(0, 64) : undefined
  const count =
    typeof body.count === 'number' && Number.isInteger(body.count) && body.count >= 0
      ? body.count
      : deliveryIds.length
  const settlement: Record<string, unknown> = {}
  if (typeof body.replyId === 'string') {
    settlement.replyId = body.replyId.slice(0, 128)
  }
  if (deliveryId !== undefined) {
    settlement.deliveryId = deliveryId.slice(0, 128)
  }
  if (outcome !== undefined) {
    settlement.outcome = outcome
  }
  if (count > 0) {
    settlement.count = count
  }
  if (deliveryIds.length > 0) {
    settlement.deliveryIds = deliveryIds
  }
  return Object.keys(settlement).length === 0 ? null : settlement
}

export function createConnectorRoutes(deps: ConnectorDeps): Hono {
  const { db, logger, keys, issuer } = deps
  const now = deps.now ?? (() => Date.now())
  const pollHoldMs = deps.pollHoldMs ?? CONNECTOR_LIMITS.initialPollHoldMs
  const maxHoldMs = CONNECTOR_LIMITS.pollTimeoutMs - 1
  const recheckMs = deps.recheckMs ?? 1_000
  const activePolls = new Set<string>()
  const helloThrottle = new TokenBucket({ ...DEFAULT_HELLO_THROTTLE, ...deps.throttle?.hello, now })
  const pollThrottle = new TokenBucket({ ...DEFAULT_POLL_THROTTLE, ...deps.throttle?.poll, now })
  const workThrottle = new TokenBucket({ ...DEFAULT_WORK_THROTTLE, now })
  const chatThrottle = new TokenBucket({ ...CHAT_THROTTLE, now })

  const router = new Hono<{ Variables: ConnectorVariables }>()

  const error = (c: Context, status: number, code: string, extra?: Record<string, unknown>) =>
    c.json({ error: code, ...extra }, status as 200)

  const payloadTooLarge = (c: Context): Response => error(c, 413, 'request_too_large')

  // A Content-Length pre-check refuses an announced oversized body before it is read; the
  // streaming bodyLimit covers chunked requests and a missing or bogus header.
  const streamingLimit = bodyLimit({
    maxSize: CONNECTOR_LIMITS.maxRequestBytes,
    onError: payloadTooLarge
  })
  const limitedBody = async (c: Context, next: () => Promise<void>): Promise<Response | void> => {
    const header = c.req.header('content-length')
    if (header !== undefined) {
      const length = Number(header)
      if (
        !Number.isSafeInteger(length) ||
        length < 0 ||
        length > CONNECTOR_LIMITS.maxRequestBytes
      ) {
        return payloadTooLarge(c)
      }
    }
    return streamingLimit(c, next)
  }

  const throttle =
    (
      bucket: TokenBucket,
      route: string
    ): ((c: Context, next: () => Promise<void>) => Promise<Response | void>) =>
    async (c, next) => {
      const { sub, mid } = identity(c)
      const retryAfterMs = bucket.take(`${sub}:${mid}`)
      if (retryAfterMs > 0) {
        c.header('Retry-After', String(Math.max(1, Math.ceil(retryAfterMs / 1_000))))
        return error(c, 429, 'rate_limited', { route, retryAfterMs })
      }
      await next()
    }

  const identity = (c: Context): { sub: string; mid: string } => {
    const { sub, mid } = c.get('connector')
    return { sub, mid }
  }

  const safeAudit = async (event: {
    accountId: string | null
    machineId?: string | null
    kind: string
    detail: Record<string, unknown>
  }): Promise<void> => {
    try {
      await insertAuditEvent(db, event)
    } catch (caught) {
      logger.warn('connector audit write failed', { kind: event.kind, ...errorFields(caught) })
    }
  }

  const requireConnector = async (
    c: Context,
    next: () => Promise<void>
  ): Promise<Response | void> => {
    try {
      const bearer = await verifyBearer(
        db,
        keys,
        c.req.header('authorization'),
        'connector',
        issuer
      )
      if (!bearer.mid) {
        return error(c, 401, 'invalid_token')
      }
      c.set('connector', { sub: bearer.sub, mid: bearer.mid })
    } catch (caught) {
      if (caught instanceof BearerError) {
        await safeAudit({
          accountId: null,
          kind: 'connector_request_rejected',
          detail: { path: c.req.path, status: caught.status, code: caught.code }
        })
        return error(c, caught.status, caught.code)
      }
      throw caught
    }
    await next()
  }

  const auditRejection = async (c: Context, next: () => Promise<void>): Promise<void> => {
    await next()
    if (![400, 401, 403, 409, 413, 429].includes(c.res.status)) {
      return
    }
    const { sub, mid } = identity(c)
    await safeAudit({
      accountId: sub,
      machineId: mid,
      kind: 'connector_request_rejected',
      detail: { path: c.req.path, status: c.res.status }
    })
  }

  router.use('/v1/connector/*', requireConnector)
  router.use('/v1/connector/*', auditRejection)
  router.use('/v1/connector/*', limitedBody)

  const clampHold = (requested: number | undefined): number => {
    const value = requested ?? pollHoldMs
    return Math.max(0, Math.min(Math.trunc(value), maxHoldMs))
  }

  const hostError = (c: Context, state: Exclude<HostState, { kind: 'ok' }>): Response => {
    if (state.kind === 'disabled') {
      return error(c, 401, 'invalid_token')
    }
    if (state.kind === 'revoked') {
      return error(c, 403, 'machine_mismatch')
    }
    return error(c, 409, 'hello_required')
  }

  const replaceHello = async (
    accountId: string,
    machineId: string,
    hello: ConnectorHelloRequest
  ): Promise<number> =>
    await db.withTransaction(async (tx) => {
      // One accepted hello is one revision: the insert starts at 1 and every conflict bumps once.
      const inserted = await tx.query(
        `INSERT INTO connector_hosts (account_id, machine_id, hello_rev, hello_received_at, hello)
         VALUES ($1, $2, 1, now(), $3::jsonb)
         ON CONFLICT (account_id, machine_id) DO UPDATE
           SET hello_rev = connector_hosts.hello_rev + 1,
               hello_received_at = now(),
               hello = EXCLUDED.hello,
               events_seq = 0
         RETURNING hello_rev`,
        [accountId, machineId, JSON.stringify(hello)]
      )
      const helloRev = asNumber(inserted.rows[0]?.hello_rev)

      if (hello.bots !== undefined) {
        await tx.query('DELETE FROM host_bots WHERE account_id = $1 AND machine_id = $2', [
          accountId,
          machineId
        ])
        for (const bot of hello.bots) {
          await tx.query(
            `INSERT INTO host_bots (account_id, machine_id, bot_id, record)
             VALUES ($1, $2, $3, $4::jsonb)
             ON CONFLICT (account_id, machine_id, bot_id) DO UPDATE SET record = EXCLUDED.record`,
            [accountId, machineId, bot.id, JSON.stringify(bot)]
          )
        }
      }

      if (hello.triggers !== undefined) {
        const existing = await tx.query(
          'SELECT trigger_id FROM host_triggers WHERE account_id = $1 AND machine_id = $2',
          [accountId, machineId]
        )
        const next = new Set(hello.triggers.map((trigger) => trigger.id))
        const removed = existing.rows
          .map((row) => String(row.trigger_id))
          .filter((id) => !next.has(id))
        await tx.query('DELETE FROM host_triggers WHERE account_id = $1 AND machine_id = $2', [
          accountId,
          machineId
        ])
        for (const trigger of hello.triggers) {
          await tx.query(
            `INSERT INTO host_triggers
               (account_id, machine_id, trigger_id, automation_id, source, event, rule)
             VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
             ON CONFLICT (account_id, machine_id, trigger_id) DO UPDATE
               SET automation_id = EXCLUDED.automation_id,
                   source = EXCLUDED.source,
                   event = EXCLUDED.event,
                   rule = EXCLUDED.rule`,
            [
              accountId,
              machineId,
              trigger.id,
              trigger.automationId,
              trigger.source,
              trigger.event,
              JSON.stringify(trigger)
            ]
          )
        }
        if (removed.length > 0) {
          await tx.query(
            `UPDATE deliveries
                SET state = 'expired', settled_at = now(), lease_until = NULL
              WHERE account_id = $1 AND machine_id = $2
                AND state = 'queued'
                AND payload->>'triggerId' = ANY($3::text[])`,
            [accountId, machineId, removed]
          )
        }
      }

      // Turning a group off takes back what still waits in it.
      await dropConsoleActions(tx, { accountId, machineId }, 'switched_off', {
        exceptGroups: consoleGroupsOf(hello.features)
      })

      await insertAuditEvent(tx, {
        accountId,
        machineId,
        kind: 'connector_hello',
        detail: {
          helloRev,
          bots: hello.bots?.length ?? null,
          triggers: hello.triggers?.length ?? null
        }
      })
      return helloRev
    })

  router.put('/v1/connector/hello', throttle(helloThrottle, 'hello'), async (c) => {
    const { sub, mid } = identity(c)
    const parsed = ConnectorHelloRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return error(c, 400, 'invalid_request')
    }
    if (parsed.data.contract !== CONNECTOR_CONTRACT_VERSION) {
      return error(c, 426, 'client_too_old')
    }
    if (parsed.data.botPages !== undefined) {
      return error(c, 404, 'bot_pages_missing')
    }
    const helloRev = await replaceHello(sub, mid, parsed.data)
    return c.json({ helloRev, features: [...CONNECTOR_V1_FEATURES] })
  })

  const collectPoll = async (
    accountId: string,
    machineId: string,
    helloRev: number,
    holdMs: number,
    signal: AbortSignal,
    shutdown: AbortSignal | undefined
  ): Promise<
    { kind: 'ok'; first: boolean; deliveries: unknown[] } | Exclude<HostState, { kind: 'ok' }>
  > => {
    const deadline = now() + holdMs
    let first = false
    let markPoll = true
    for (;;) {
      // A closed socket or a shutdown frees the machine's poll slot now, not when the hold ends.
      if (signal.aborted || shutdown?.aborted === true) {
        return { kind: 'ok', first, deliveries: [] }
      }
      const state = await hostState(db, accountId, machineId, helloRev)
      if (state.kind !== 'ok') {
        return state
      }
      const leased = await leaseDeliveries(db, { accountId, machineId, helloRev, markPoll })
      markPoll = false
      if (leased.kind !== 'ok') {
        return { kind: 'missing' }
      }
      first = first || leased.first
      if (leased.deliveries.length > 0) {
        const deliveries: unknown[] = []
        const returned = new Set<string>()
        const unparseable: string[] = []
        let bytes = 0
        for (const row of leased.deliveries) {
          const delivery = deliveryOf(row, deps.encryptionKey)
          if (delivery === null) {
            unparseable.push(row.id)
            continue
          }
          const size = Buffer.byteLength(JSON.stringify(delivery), 'utf8')
          if (deliveries.length > 0 && bytes + size > CONNECTOR_LIMITS.maxPollDeliveryBytes) {
            break
          }
          deliveries.push(delivery)
          returned.add(row.id)
          bytes += size
        }
        const unreturned = leased.deliveries
          .map((row) => row.id)
          .filter((id) => !returned.has(id) && !unparseable.includes(id))
        // A malformed row is settled so it cannot become a sticky head; what the byte cap withheld
        // goes back to the queue now instead of waiting out its lease.
        if (unparseable.length > 0) {
          await settleUnsupportedDeliveries(db, {
            accountId,
            machineId,
            ids: unparseable,
            reason: 'unparseable'
          })
        }
        if (unreturned.length > 0) {
          await releaseDeliveryLeases(db, { accountId, machineId, ids: unreturned })
        }
        if (deliveries.length > 0) {
          return { kind: 'ok', first, deliveries }
        }
      }
      const remaining = deadline - now()
      if (remaining <= 0) {
        return { kind: 'ok', first, deliveries: [] }
      }
      const waitMs = Math.min(recheckMs, remaining)
      const work = deps.notifier
        ? deps.notifier.wait(`${accountId}:${machineId}`, waitMs)
        : delay(waitMs)
      await new Promise<void>((resolve) => {
        const finish = (): void => {
          signal.removeEventListener('abort', finish)
          shutdown?.removeEventListener('abort', finish)
          resolve()
        }
        signal.addEventListener('abort', finish, { once: true })
        shutdown?.addEventListener('abort', finish, { once: true })
        void work.then(finish, finish)
      })
    }
  }

  router.post('/v1/connector/poll', throttle(pollThrottle, 'poll'), async (c) => {
    const { sub, mid } = identity(c)
    const parsed = ConnectorPollRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return error(c, 400, 'invalid_request')
    }
    const holdMs = clampHold(parsed.data.holdMs)
    const key = `${sub}:${mid}`
    // One held poll per machine: a second returns at once rather than queueing behind the first,
    // after the same state and hello checks the held poll would have made.
    if (activePolls.has(key)) {
      const state = await hostState(db, sub, mid, parsed.data.helloRev)
      if (state.kind !== 'ok') {
        return hostError(c, state)
      }
      return c.json({ v: 1 as const, serverNow: now(), holdMs: 0, deliveries: [] })
    }
    activePolls.add(key)
    try {
      const result = await collectPoll(
        sub,
        mid,
        parsed.data.helloRev,
        holdMs,
        c.req.raw.signal,
        deps.shutdown
      )
      if (result.kind !== 'ok') {
        return hostError(c, result)
      }
      const unsettled = result.first
        ? await listUnsettled(db, { accountId: sub, machineId: mid })
        : []
      return c.json({
        v: 1 as const,
        serverNow: now(),
        holdMs,
        ...(unsettled.length > 0 ? { unsettled } : {}),
        deliveries: result.deliveries
      })
    } finally {
      activePolls.delete(key)
    }
  })

  router.post('/v1/connector/acks', async (c) => {
    const { sub, mid } = identity(c)
    const parsed = ConnectorAcksRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return error(c, 400, 'invalid_request')
    }
    if (parsed.data.acks.length > MAX_ACKS_PER_REQUEST) {
      return error(c, 400, 'invalid_request')
    }
    const state = await hostState(db, sub, mid, parsed.data.helloRev)
    if (state.kind !== 'ok') {
      return hostError(c, state)
    }
    const answers = new Map<string, ConsoleAnswer>()
    const acks = parsed.data.acks.map((ack): Ack => {
      if (ack.step !== 'done' || !('console' in ack.result)) {
        return ack
      }
      // Passed on below, once the delivery proves to be this host's, and kept out of its record.
      const { console: answer, ...result } = ack.result
      answers.set(ack.deliveryId, answer ?? {})
      return {
        ...ack,
        result: 'reason' in result ? { ...result, reason: knownRefusal(result.reason) } : result
      }
    })
    const settled = await db.withTransaction(async (tx) =>
      settleAcks(tx, { accountId: sub, machineId: mid, acks })
    )
    for (const { deliveryId } of settled) {
      deps.consoleAnswers?.settled(deliveryId, answers.get(deliveryId))
    }
    return c.body(null, 204)
  })

  router.post('/v1/connector/events', async (c) => {
    const { sub, mid } = identity(c)
    const parsed = ConnectorEventsRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return error(c, 400, 'invalid_request')
    }
    const state = await hostState(db, sub, mid, parsed.data.helloRev)
    if (state.kind !== 'ok') {
      return hostError(c, state)
    }
    const updated = await db.query(
      `UPDATE connector_hosts
          SET events_seq = GREATEST(events_seq, $3)
        WHERE account_id = $1 AND machine_id = $2 AND hello_rev = $4
        RETURNING hello_rev`,
      [sub, mid, parsed.data.seq, parsed.data.helloRev]
    )
    if (!updated.rows[0]) {
      return error(c, 409, 'hello_required')
    }
    return c.body(null, 204)
  })

  router.post('/v1/connector/replies', async (c) => {
    const { sub, mid } = identity(c)
    const parsed = ConnectorReplyRequestSchema.safeParse(await readJson(c))
    if (!parsed.success) {
      return error(c, 400, 'invalid_request')
    }
    // Keep only settlement fields: agent prose is never stored.
    const settlement = replySettlement(parsed.data)
    if (settlement) {
      await insertAuditEvent(db, {
        accountId: sub,
        machineId: mid,
        kind: 'connector_reply_settled',
        detail: settlement
      })
    }
    return c.json({ status: 'queued' as const })
  })

  // Asked first by a host, so it never sends its work to a cloud that would drop it.
  const { encryptionKey } = deps
  if (encryptionKey !== undefined) {
    router.get(CONNECTOR_WORK_PATH, (c) =>
      c.json({ v: 1 as const, takes: [CONNECTOR_WORK_AUTOMATIONS] })
    )
    router.put(CONNECTOR_WORK_PATH, throttle(workThrottle, 'work'), async (c) => {
      const { sub, mid } = identity(c)
      const parsed = WorkReportSchema.safeParse(await readJson(c))
      if (!parsed.success) {
        return error(c, 400, 'invalid_request')
      }
      const outcome = await applyWorkReport(
        db,
        encryptionKey,
        { accountId: sub, machineId: mid },
        parsed.data
      )
      if (outcome === 'machine_revoked') {
        return error(c, 403, 'machine_mismatch')
      }
      return outcome === 'taken' ? c.body(null, 204) : error(c, 409, 'work_out_of_step')
    })
  }

  // Passes a chat straight on to the pages that have it open, and keeps none of it.
  const { chats } = deps
  if (chats !== undefined) {
    router.post(CONNECTOR_CHAT_PATH, throttle(chatThrottle, 'chat'), async (c) => {
      const { sub, mid } = identity(c)
      const parsed = ConsoleChatUpdateSchema.safeParse(await readJson(c))
      if (!parsed.success) {
        return error(c, 400, 'invalid_request')
      }
      return c.json(chats.take({ accountId: sub, machineId: mid }, parsed.data))
    })
  }

  router.post('/v1/connector/actions', (c) =>
    c.json({
      ok: false as const,
      refusal: 'unsupported',
      message: 'This connector service does not implement bot actions yet.'
    })
  )

  const refuse = (c: Context) => error(c, 404, 'unsupported')
  const deferConnector = (c: Context) =>
    c.req.method === 'PUT' || c.req.method === 'DELETE' ? c.body(null, 204) : refuse(c)

  const github = deps.github
    ? createGitHubHandlers({
        db,
        logger,
        config: deps.github.config,
        publicBaseUrl: deps.github.publicBaseUrl,
        ...(deps.github.api ? { api: deps.github.api } : {}),
        ...(deps.github.fetch ? { fetch: deps.github.fetch } : {}),
        ...(deps.github.now ? { now: deps.github.now } : {})
      })
    : null

  if (github) {
    router.post('/v1/connector/github/connect', github.connect)
    router.post('/v1/connector/github/connect/redeem', github.redeem)
    router.get('/v1/connector/github/state', github.state)
    router.delete('/v1/connector/github/link', github.unlink)
    router.put('/v1/connector/github/default-bot', github.defaultBot)
    router.get('/v1/connector/github/users', github.users)
    // Browser-bound: no bearer, the trip and its state cookie are the authority.
    router.get('/oauth/github/start', github.start)
    router.get('/oauth/github/callback', github.callback)
  }

  // bot-pages is deliberately absent: a 404 keeps the client from staging a partial inventory.
  router.all('/v1/connector/bot-pages', refuse)
  router.get('/v1/connector/wake', refuse)
  const deferred = github
    ? ['slack', 'linear', 'links', 'access-requests', 'bots']
    : ['github', 'slack', 'linear', 'links', 'access-requests', 'bots']
  for (const prefix of deferred) {
    router.all(`/v1/connector/${prefix}`, deferConnector)
    router.all(`/v1/connector/${prefix}/*`, deferConnector)
  }
  // Deferred shares still sit behind a connector token: 401/403 before 404, never an open probe.
  router.use('/v1/shares', requireConnector)
  router.use('/v1/shares/*', requireConnector)
  router.all('/v1/shares', refuse)
  router.all('/v1/shares/*', refuse)
  router.all('/v1/connector/*', deferConnector)

  router.onError((caught, c) => {
    if (caught instanceof RequestTooLarge) {
      return error(c, 413, 'request_too_large')
    }
    if (caught instanceof InvalidRequest) {
      return error(c, 400, 'invalid_request')
    }
    if (caught instanceof BearerError) {
      return error(c, caught.status, caught.code)
    }
    if (caught instanceof z.ZodError) {
      return error(c, 400, 'invalid_request')
    }
    logger.error('connector request failed', {
      requestId: c.get('requestId'),
      ...errorFields(caught)
    })
    return error(c, 500, 'internal')
  })

  return router as unknown as Hono
}
