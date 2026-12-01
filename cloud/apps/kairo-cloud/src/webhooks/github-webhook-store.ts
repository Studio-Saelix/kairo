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
import type {
  InstallationLifecyclePayload,
  NormalizedGitHubEvent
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
  if (result.rows.length === 0) return { kind: 'unknown' }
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
    if (!owners.has(accountId)) owners.set(accountId, String(row.github_user_id))
  }
  return owners
}

// The people a hello lists for this installation, across every bot the account's hosts list.
async function loadMembers(
  db: Queryable,
  accountIds: readonly string[],
  installationId: string
): Promise<Map<string, Set<string>>> {
  const result = await db.query(
    'SELECT account_id, hello FROM connector_hosts WHERE account_id = ANY($1::uuid[])',
    [accountIds]
  )
  const members = new Map<string, Set<string>>()
  for (const row of result.rows) {
    const accountId = String(row.account_id)
    const set = members.get(accountId) ?? new Set<string>()
    const hello = row.hello
    if (isRecord(hello) && Array.isArray(hello.bots)) {
      for (const bot of hello.bots) {
        if (!isRecord(bot) || !Array.isArray(bot.sharedAppWorkspaces)) continue
        for (const workspace of bot.sharedAppWorkspaces) {
          if (!isRecord(workspace) || workspace.source !== 'github') continue
          if (String(workspace.workspaceId) !== installationId) continue
          if (!Array.isArray(workspace.members)) continue
          for (const member of workspace.members) {
            if (typeof member === 'string') set.add(member)
          }
        }
      }
    }
    members.set(accountId, set)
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
    if (!parsed.success || parsed.data.source !== 'github') return []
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

function triggerEventOf(
  event: NormalizedGitHubEvent,
  fromOwner: boolean
): Record<string, unknown> {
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
    ...(event.text === undefined ? {} : { text: event.text })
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
    if (inserted.rows.length === 0) return 'duplicate'

    const owners = await loadOwners(tx, accounts)
    const members = await loadMembers(tx, accounts, event.installationId)
    const rules = await loadRules(tx, accounts, event.event)
    const sourceEvent = sourceEventOf(event)
    const matched: string[] = []
    let enqueued = 0
    let deliveryDuplicates = 0

    for (const stored of rules) {
      const ownerUserId = owners.get(stored.accountId)
      if (ownerUserId === undefined) continue
      const fromOwner = event.actorId === ownerUserId
      const privileged =
        fromOwner || (members.get(stored.accountId)?.has(event.actorId) ?? false)
      // A stranger may only reach a rule that names them; a catch-all rule is not a stranger's way
      // into an owner-authority run.
      if (!privileged && !(stored.rule.from?.includes(event.actorId) ?? false)) continue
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
        throw new Error('connector queue is full')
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
      if (result.kind === 'enqueued') enqueued += 1
      if (result.kind === 'duplicate') deliveryDuplicates += 1
    }

    const outcome: IngestOutcome =
      enqueued > 0 ? 'enqueued' : matched.length > 0 ? 'delivery_duplicate' : 'ignored'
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

// installation and installation_repositories only keep known installations current; they never
// create a binding and never produce a delivery.
export async function applyInstallationLifecycle(
  db: Database,
  input: Readonly<{
    event: 'installation' | 'installation_repositories'
    payload: InstallationLifecyclePayload
  }>
): Promise<boolean> {
  const { event, payload } = input
  const installationId = String(payload.installation.id)
  return await db.withTransaction(async (tx) => {
    if (event === 'installation') {
      if (payload.action === 'deleted') {
        const removed = await tx.query(
          'DELETE FROM github_installations WHERE installation_id = $1 RETURNING installation_id',
          [installationId]
        )
        return (removed.rowCount ?? 0) > 0
      }
      if (payload.action === 'suspend' || payload.action === 'unsuspend') {
        const updated = await tx.query(
          `UPDATE github_installations
              SET suspended_at = CASE WHEN $2 THEN now() ELSE NULL END
            WHERE installation_id = $1
            RETURNING installation_id`,
          [installationId, payload.action === 'suspend']
        )
        return (updated.rowCount ?? 0) > 0
      }
      if (payload.action === 'created') {
        const updated = await tx.query(
          `UPDATE github_installations
              SET target_login = COALESCE($2, target_login),
                  target_type = COALESCE($3, target_type),
                  repository_selection = COALESCE($4, repository_selection),
                  suspended_at = NULL
            WHERE installation_id = $1
            RETURNING installation_id`,
          [
            installationId,
            payload.installation.account?.login ?? null,
            payload.installation.account === undefined
              ? null
              : payload.installation.account.type === 'Organization'
                ? 'Organization'
                : 'User',
            payload.installation.repository_selection ?? null
          ]
        )
        if ((updated.rowCount ?? 0) === 0) return false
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
        return true
      }
      return false
    }

    if (payload.action !== 'added' && payload.action !== 'removed') return false
    const known = await tx.query(
      'SELECT repositories FROM github_installations WHERE installation_id = $1 LIMIT 1',
      [installationId]
    )
    if (known.rows.length === 0) return false
    const selection = payload.repository_selection ?? payload.installation.repository_selection
    if (selection === 'all') {
      await tx.query(
        `UPDATE github_installations
            SET repositories = NULL, repository_selection = $2
          WHERE installation_id = $1`,
        [installationId, 'all']
      )
      return true
    }
    const current = Array.isArray(known.rows[0]?.repositories)
      ? (known.rows[0]?.repositories as { fullName: string }[])
      : []
    const next = new Map(current.map((repo) => [repo.fullName, repo]))
    for (const repo of payload.repositories_added ?? []) {
      next.set(repo.full_name, { fullName: repo.full_name })
    }
    for (const repo of payload.repositories_removed ?? []) next.delete(repo.full_name)
    await tx.query(
      `UPDATE github_installations
          SET repositories = $2::jsonb, repository_selection = $3
        WHERE installation_id = $1`,
      [installationId, JSON.stringify([...next.values()]), 'selected']
    )
    return true
  })
}
