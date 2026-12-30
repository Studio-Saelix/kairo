import {
  ConnectorTriggerSchema,
  matchesTrigger,
  type ConnectorEventTrigger,
  type ConnectorSourceEvent
} from '@orca-cloud/connector-contract'
import type { Database, Queryable } from '../db/pool.js'
import { enqueueDeliveryIn, triggerExpiresAt } from '../connector/connector-queue.js'
import { insertAuditEvent } from '../identity/identity-store.js'
import type { Logger } from '../logger.js'
import {
  installationContentKey,
  type InstallationLifecyclePayload,
  type NormalizedGitHubEvent
} from './github-webhook-payload.js'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export type InstallationResolution =
  | { kind: 'known'; accounts: readonly string[] }
  | { kind: 'unknown' }
  | { kind: 'suspended' }
  | { kind: 'disabled' }

// An installation bound by a connect trip may be visible to more than one account; a row that is
// suspended or whose account is disabled takes no events.
export async function resolveInstallation(
  db: Queryable,
  installationId: string
): Promise<InstallationResolution> {
  const result = await db.query(
    `SELECT gi.account_id, gi.suspended_at, a.disabled_at
       FROM github_installations gi
       JOIN accounts a ON a.id = gi.account_id
      WHERE gi.installation_id = $1
      ORDER BY gi.account_id, gi.github_user_id`,
    [installationId]
  )
  if (result.rows.length === 0) {
    return { kind: 'unknown' }
  }
  const live = result.rows.filter((row) => row.suspended_at === null && row.disabled_at === null)
  if (live.length === 0) {
    return result.rows.every((row) => row.disabled_at === null)
      ? { kind: 'suspended' }
      : { kind: 'disabled' }
  }
  return { kind: 'known', accounts: [...new Set(live.map((row) => String(row.account_id)))] }
}

async function loadOwners(
  db: Queryable,
  accountIds: readonly string[]
): Promise<Map<string, string>> {
  const result = await db.query(
    `SELECT account_id, github_user_id
       FROM github_links
      WHERE account_id = ANY($1::uuid[])
      ORDER BY account_id, linked_at ASC, github_user_id ASC`,
    [accountIds]
  )
  const owners = new Map<string, string>()
  for (const row of result.rows) {
    const accountId = String(row.account_id)
    if (!owners.has(accountId)) {
      owners.set(accountId, String(row.github_user_id))
    }
  }
  return owners
}

// The people a hello lists for this installation, per bot: a rule owned by one bot must never see
// another bot's members.
async function loadMembers(
  db: Queryable,
  accountIds: readonly string[],
  installationId: string
): Promise<Map<string, Map<string, Set<string>>>> {
  const result = await db.query(
    'SELECT account_id, hello FROM connector_hosts WHERE account_id = ANY($1::uuid[])',
    [accountIds]
  )
  const members = new Map<string, Map<string, Set<string>>>()
  for (const row of result.rows) {
    const accountId = String(row.account_id)
    const byBot = members.get(accountId) ?? new Map<string, Set<string>>()
    const hello = row.hello
    if (isRecord(hello) && Array.isArray(hello.bots)) {
      for (const bot of hello.bots) {
        if (
          !isRecord(bot) ||
          typeof bot.id !== 'string' ||
          !Array.isArray(bot.sharedAppWorkspaces)
        ) {
          continue
        }
        const set = byBot.get(bot.id) ?? new Set<string>()
        for (const workspace of bot.sharedAppWorkspaces) {
          if (!isRecord(workspace) || workspace.source !== 'github') {
            continue
          }
          if (String(workspace.workspaceId) !== installationId) {
            continue
          }
          if (!Array.isArray(workspace.members)) {
            continue
          }
          for (const member of workspace.members) {
            if (typeof member === 'string') {
              set.add(member)
            }
          }
        }
        byBot.set(bot.id, set)
      }
    }
    members.set(accountId, byBot)
  }
  return members
}

type StoredRule = {
  accountId: string
  machineId: string
  rule: ConnectorEventTrigger
}

async function loadRules(
  db: Queryable,
  accountIds: readonly string[],
  event: string
): Promise<StoredRule[]> {
  const result = await db.query(
    `SELECT account_id, machine_id, rule
       FROM host_triggers
      WHERE account_id = ANY($1::uuid[]) AND source = 'github' AND event = $2
      ORDER BY account_id, machine_id, trigger_id`,
    [accountIds, event]
  )
  return result.rows.flatMap((row) => {
    const parsed = ConnectorTriggerSchema.safeParse(row.rule)
    if (!parsed.success || parsed.data.source !== 'github') {
      return []
    }
    return [
      {
        accountId: String(row.account_id),
        machineId: String(row.machine_id),
        rule: parsed.data
      }
    ]
  })
}

export type IngestOutcome = 'duplicate' | 'enqueued' | 'ignored' | 'delivery_duplicate'

export type IngestDeps = Readonly<{
  db: Database
  logger: Logger
  appBotUserId: string
  // Injected so a failing queue can prove the webhook row rolls back with it.
  enqueue?: typeof enqueueDeliveryIn
  now?: () => number
}>

function sourceEventOf(event: NormalizedGitHubEvent): ConnectorSourceEvent {
  return {
    source: 'github',
    event: event.event,
    actorId: event.actorId,
    in: event.in,
    inRef: event.inRef,
    subject: event.subject,
    subjectRef: event.subjectRef,
    ...(event.text === undefined ? {} : { text: event.text }),
    ...(event.label === undefined ? {} : { label: event.label })
  }
}

function triggerEventOf(event: NormalizedGitHubEvent, fromOwner: boolean): Record<string, unknown> {
  return {
    key: event.contentKey,
    actorId: event.actorId,
    occurredAt: event.occurredAt,
    ...(fromOwner ? { fromOwner: true } : {}),
    ...(event.pr === undefined ? {} : { pr: event.pr }),
    subject: event.subject,
    actor: event.actor,
    place: event.place,
    ...(event.url === undefined ? {} : { url: event.url }),
    ...(event.text === undefined ? {} : { text: event.text }),
    ...(event.label === undefined ? {} : { label: event.label })
  }
}

// The signed-content row and every delivery it produces commit together: a queue failure leaves no
// webhook_deliveries row, so GitHub's retry is the first one that can enqueue.
export async function ingestGitHubEvent(
  deps: IngestDeps,
  input: Readonly<{
    accounts: readonly string[]
    event: NormalizedGitHubEvent
    deliveryId: string | null
  }>
): Promise<IngestOutcome> {
  const { db, logger, appBotUserId } = deps
  const now = deps.now ?? (() => Date.now())
  const enqueue = deps.enqueue ?? enqueueDeliveryIn
  const { event, accounts, deliveryId } = input
  return await db.withTransaction(async (tx) => {
    const inserted = await tx.query(
      `INSERT INTO webhook_deliveries (provider, content_key, delivery_id, account_id, outcome)
       VALUES ('github', $1, $2, $3, 'processing')
       ON CONFLICT (provider, content_key) DO NOTHING
       RETURNING provider`,
      [event.contentKey, deliveryId, accounts[0] ?? null]
    )
    if (inserted.rows.length === 0) {
      return 'duplicate'
    }

    const owners = await loadOwners(tx, accounts)
    const members = await loadMembers(tx, accounts, event.installationId)
    const rules = await loadRules(tx, accounts, event.event)
    const sourceEvent = sourceEventOf(event)
    const matched: string[] = []
    const fullHosts = new Set<string>()
    let accepted = 0
    let enqueued = 0
    let deliveryDuplicates = 0

    for (const stored of rules) {
      const ownerUserId = owners.get(stored.accountId)
      if (ownerUserId === undefined) {
        continue
      }
      const isOwner = event.actorId === ownerUserId
      // fromOwner is legal only on pr_opened; the contract says other owner events must not carry it.
      const fromOwner = event.event === 'pr_opened' && isOwner
      const member =
        members.get(stored.accountId)?.get(stored.rule.botId)?.has(event.actorId) ?? false
      const privileged = isOwner || member
      // A check belongs to the installation and repo, not to a person: ci_failed bypasses the person
      // gate. Every other event still needs the owner, the rule bot's member, or an explicit `from`.
      const personGate =
        event.event === 'ci_failed' ||
        privileged ||
        (stored.rule.from?.includes(event.actorId) ?? false)
      if (!personGate) {
        continue
      }
      if (
        !matchesTrigger(stored.rule, sourceEvent, {
          botUserId: appBotUserId,
          ownerUserId
        })
      ) {
        continue
      }
      matched.push(stored.rule.id)
      const result = await enqueue(tx, {
        accountId: stored.accountId,
        machineId: stored.machineId,
        delivery: {
          conversation: { source: 'github', externalId: event.subject },
          payload: {
            kind: 'trigger',
            automationId: stored.rule.automationId,
            triggerId: stored.rule.id,
            botId: stored.rule.botId,
            event: triggerEventOf(event, fromOwner)
          },
          dedupeKey: `github:${event.contentKey}:${stored.rule.id}`,
          expiresAt: triggerExpiresAt(stored.rule.graceMinutes, now())
        },
        logger
      })
      if (result.kind === 'full') {
        const host = `${stored.accountId}:${stored.machineId}`
        if (!fullHosts.has(host)) {
          fullHosts.add(host)
          await insertAuditEvent(tx, {
            accountId: stored.accountId,
            machineId: stored.machineId,
            kind: 'github_trigger_skipped',
            detail: {
              reason: 'queue_full',
              triggerId: stored.rule.id,
              queued: result.queued,
              bytes: result.bytes
            }
          })
        }
        continue
      }
      if (result.kind === 'refused') {
        logger.warn('github trigger refused by host', {
          accountId: stored.accountId,
          machineId: stored.machineId,
          triggerId: stored.rule.id,
          reason: result.reason
        })
        continue
      }
      accepted += 1
      if (result.kind === 'enqueued') {
        enqueued += 1
      }
      if (result.kind === 'duplicate') {
        deliveryDuplicates += 1
      }
    }

    // A full host is transient and skippable while another host took the event. Only an event no
    // host accepted fails the request, so GitHub retries and the dedupe row rolls back with it.
    if (accepted === 0 && fullHosts.size > 0) {
      throw new Error('connector queue is full')
    }

    const outcome: IngestOutcome =
      enqueued > 0
        ? 'enqueued'
        : matched.length > 0 && accepted > 0
          ? 'delivery_duplicate'
          : 'ignored'
    await tx.query(
      `UPDATE webhook_deliveries SET outcome = $2
        WHERE provider = 'github' AND content_key = $1`,
      [event.contentKey, outcome]
    )
    await insertAuditEvent(tx, {
      accountId: accounts[0] ?? null,
      kind: 'github_webhook',
      detail: {
        deliveryId,
        event: event.githubEvent,
        action: event.action,
        installationId: event.installationId,
        repoId: event.repoId,
        matchedTriggerIds: matched,
        outcome
      }
    })
    logger.debug('github webhook matched', {
      event: event.githubEvent,
      action: event.action,
      installationId: event.installationId,
      repoId: event.repoId,
      matched: matched.length,
      enqueued,
      deliveryDuplicates
    })
    return outcome
  })
}

export type LifecycleOutcome = 'applied' | 'duplicate' | 'ignored' | 'unknown'

// installation and installation_repositories only keep known installations current; they never
// create a binding and never produce a delivery. The signed-content row commits with the state
// change, so a replay is a no-op and a captured `created` cannot resurrect a suspension.
export async function applyInstallationLifecycle(
  db: Database,
  input: Readonly<{
    event: 'installation' | 'installation_repositories'
    payload: InstallationLifecyclePayload
    deliveryId: string | null
  }>
): Promise<LifecycleOutcome> {
  const { event, payload, deliveryId } = input
  const installationId = String(payload.installation.id)
  const contentKey = installationContentKey(event, payload)
  return await db.withTransaction(async (tx) => {
    const inserted = await tx.query(
      `INSERT INTO webhook_deliveries (provider, content_key, delivery_id, account_id, outcome)
       VALUES ('github', $1, $2, NULL, 'processing')
       ON CONFLICT (provider, content_key) DO NOTHING
       RETURNING provider`,
      [contentKey, deliveryId]
    )
    if (inserted.rows.length === 0) {
      return 'duplicate'
    }

    const outcome = await applyLifecycleIn(tx, event, payload, installationId)
    await tx.query(
      `UPDATE webhook_deliveries SET outcome = $2
        WHERE provider = 'github' AND content_key = $1`,
      [contentKey, outcome]
    )
    return outcome
  })
}

// GitHub's signed updated_at orders lifecycle transitions; an absent or unparseable value is
// treated as "no ordering information" rather than a reason to reject the event.
function signedInstant(payload: InstallationLifecyclePayload): string | null {
  const value = payload.installation.updated_at
  if (value === undefined) {
    return null
  }
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null
}

async function rowExists(tx: Queryable, installationId: string): Promise<boolean> {
  const result = await tx.query(
    'SELECT 1 FROM github_installations WHERE installation_id = $1 LIMIT 1',
    [installationId]
  )
  return result.rows.length > 0
}

async function applyLifecycleIn(
  tx: Queryable,
  event: 'installation' | 'installation_repositories',
  payload: InstallationLifecyclePayload,
  installationId: string
): Promise<Exclude<LifecycleOutcome, 'duplicate'>> {
  const orderBy = signedInstant(payload)
  if (event === 'installation') {
    if (payload.action === 'deleted') {
      const removed = await tx.query(
        `DELETE FROM github_installations
          WHERE installation_id = $1
            AND ($2::timestamptz IS NULL OR installation_updated_at IS NULL
                 OR installation_updated_at <= $2::timestamptz)
          RETURNING installation_id`,
        [installationId, orderBy]
      )
      if ((removed.rowCount ?? 0) > 0) {
        return 'applied'
      }
      return (await rowExists(tx, installationId)) ? 'ignored' : 'unknown'
    }
    if (payload.action === 'suspend' || payload.action === 'unsuspend') {
      const updated = await tx.query(
        `UPDATE github_installations
            SET suspended_at = CASE WHEN $2 THEN now() ELSE NULL END,
                installation_updated_at = COALESCE($3::timestamptz, installation_updated_at)
          WHERE installation_id = $1
            AND ($3::timestamptz IS NULL OR installation_updated_at IS NULL
                 OR installation_updated_at <= $3::timestamptz)
          RETURNING installation_id`,
        [installationId, payload.action === 'suspend', orderBy]
      )
      if ((updated.rowCount ?? 0) > 0) {
        return 'applied'
      }
      return (await rowExists(tx, installationId)) ? 'ignored' : 'unknown'
    }
    if (payload.action === 'created') {
      // created must never clear a suspension: only an explicit unsuspend does.
      const updated = await tx.query(
        `UPDATE github_installations
            SET target_login = COALESCE($2, target_login),
                target_type = COALESCE($3, target_type),
                repository_selection = COALESCE($4, repository_selection),
                installation_updated_at = COALESCE($5::timestamptz, installation_updated_at)
          WHERE installation_id = $1
            AND ($5::timestamptz IS NULL OR installation_updated_at IS NULL
                 OR installation_updated_at <= $5::timestamptz)
          RETURNING installation_id`,
        [
          installationId,
          payload.installation.account?.login ?? null,
          payload.installation.account === undefined
            ? null
            : payload.installation.account.type === 'Organization'
              ? 'Organization'
              : 'User',
          payload.installation.repository_selection ?? null,
          orderBy
        ]
      )
      if ((updated.rowCount ?? 0) === 0) {
        return (await rowExists(tx, installationId)) ? 'ignored' : 'unknown'
      }
      if (payload.repositories !== undefined) {
        await tx.query(
          'UPDATE github_installations SET repositories = $2::jsonb WHERE installation_id = $1',
          [
            installationId,
            payload.installation.repository_selection === 'all'
              ? null
              : JSON.stringify(payload.repositories.map((repo) => ({ fullName: repo.full_name })))
          ]
        )
      }
      return 'applied'
    }
    return 'ignored'
  }

  if (payload.action !== 'added' && payload.action !== 'removed') {
    return 'ignored'
  }
  const known = await tx.query(
    `SELECT repositories, installation_updated_at
       FROM github_installations WHERE installation_id = $1 LIMIT 1`,
    [installationId]
  )
  if (known.rows.length === 0) {
    return 'unknown'
  }
  const storedAt = known.rows[0]?.installation_updated_at
  if (orderBy !== null && storedAt !== null && storedAt !== undefined) {
    const stored = new Date(String(storedAt)).getTime()
    if (Number.isFinite(stored) && stored > Date.parse(orderBy)) {
      return 'ignored'
    }
  }
  const selection = payload.repository_selection ?? payload.installation.repository_selection
  if (selection === 'all') {
    await tx.query(
      `UPDATE github_installations
          SET repositories = NULL, repository_selection = $2,
              installation_updated_at = COALESCE($3::timestamptz, installation_updated_at)
        WHERE installation_id = $1`,
      [installationId, 'all', orderBy]
    )
    return 'applied'
  }
  const current = Array.isArray(known.rows[0]?.repositories)
    ? (known.rows[0]?.repositories as { fullName: string }[])
    : []
  const next = new Map(current.map((repo) => [repo.fullName, repo]))
  for (const repo of payload.repositories_added ?? []) {
    next.set(repo.full_name, { fullName: repo.full_name })
  }
  for (const repo of payload.repositories_removed ?? []) {
    next.delete(repo.full_name)
  }
  await tx.query(
    `UPDATE github_installations
        SET repositories = $2::jsonb, repository_selection = $3,
            installation_updated_at = COALESCE($4::timestamptz, installation_updated_at)
      WHERE installation_id = $1`,
    [installationId, JSON.stringify([...next.values()]), 'selected', orderBy]
  )
  return 'applied'
}
