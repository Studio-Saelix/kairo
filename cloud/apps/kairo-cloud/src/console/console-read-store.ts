import {
  CONSOLE_CHAT_FEATURE,
  CONSOLE_GROUP_FEATURES,
  type ConsoleGroup
} from '@orca-cloud/connector-contract'
import type { Queryable } from '../db/pool.js'
import { WORK_FRESH_SECONDS } from '../work/work-store.js'

const asDate = (value: unknown): Date => (value instanceof Date ? value : new Date(String(value)))
const asDateOrNull = (value: unknown): Date | null =>
  value === null || value === undefined ? null : asDate(value)
const asString = (value: unknown): string =>
  value === null || value === undefined ? '' : String(value)
const asStringOrNull = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value)
const asNumber = (value: unknown): number => Number(value ?? 0)
const asObject = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

// 2 x CONNECTOR_LIMITS.pollTimeoutMs (70 s): a host that missed one held poll is still online.
export const HOST_ONLINE_WINDOW_SECONDS = 140

// Fixed, honest table limits. The console has no pagination: each page says how many it shows.
export const HOST_LIMIT = 100
export const BOT_LIMIT = 500
export const TRIGGER_LIMIT = 500
export const DELIVERY_BACKLOG_LIMIT = 100
export const DELIVERY_OUTCOME_LIMIT = 50
export const ARTIFACT_LIMIT = 100
export const AUDIT_LIMIT = 100
export const GITHUB_LINK_LIMIT = 100
export const GITHUB_INSTALLATION_LIMIT = 100

export type HostRow = Readonly<{
  machineId: string
  name: string | null
  platform: string | null
  lastSeenAt: Date | null
  revokedAt: Date | null
  hostName: string | null
  ownerName: string | null
  runtime: string | null
  orcaVersion: string | null
  helloReceivedAt: Date | null
  lastPollAt: Date | null
  // The newest of its polls and its work reports; a host whose bots use no connector only reports.
  lastHeardAt: Date | null
  online: boolean
  // False for a computer that only shows another host's work. An older Kairo doesn't say.
  runsWork: boolean
}>

export async function listHosts(db: Queryable, accountId: string): Promise<HostRow[]> {
  const result = await db.query(
    `SELECT m.machine_id, m.name, m.platform, m.last_seen_at, m.revoked_at,
            COALESCE(ch.hello->>'hostName', wr.host_name) AS host_name,
            wr.runs_work IS NOT false AS runs_work,
            ch.hello->>'ownerName' AS owner_name,
            ch.hello->>'runtime' AS runtime,
            ch.hello->>'orcaVersion' AS orca_version,
            ch.hello_received_at,
            ch.last_poll_at,
            GREATEST(ch.last_poll_at, wr.reported_at) AS last_heard_at,
            COALESCE(ch.last_poll_at > now() - $2::int * interval '1 second', false)
              OR COALESCE(wr.reported_at > now() - $4::int * interval '1 second', false) AS online
       FROM machines m
       LEFT JOIN connector_hosts ch
         ON ch.account_id = m.account_id AND ch.machine_id = m.machine_id
       LEFT JOIN host_work_reports wr
         ON wr.account_id = m.account_id AND wr.machine_id = m.machine_id
      WHERE m.account_id = $1
      ORDER BY last_heard_at DESC NULLS LAST, m.machine_id
      LIMIT $3`,
    [accountId, HOST_ONLINE_WINDOW_SECONDS, HOST_LIMIT, WORK_FRESH_SECONDS]
  )
  return result.rows.map((row) => ({
    machineId: asString(row.machine_id),
    name: asStringOrNull(row.name),
    platform: asStringOrNull(row.platform),
    lastSeenAt: asDateOrNull(row.last_seen_at),
    revokedAt: asDateOrNull(row.revoked_at),
    hostName: asStringOrNull(row.host_name),
    ownerName: asStringOrNull(row.owner_name),
    runtime: asStringOrNull(row.runtime),
    orcaVersion: asStringOrNull(row.orca_version),
    helloReceivedAt: asDateOrNull(row.hello_received_at),
    lastPollAt: asDateOrNull(row.last_poll_at),
    lastHeardAt: asDateOrNull(row.last_heard_at),
    online: row.online === true,
    runsWork: row.runs_work === true
  }))
}

/** Null for a host that isn't this account's or was revoked. */
export async function findActionHost(
  db: Queryable,
  accountId: string,
  machineId: string
): Promise<{
  isOnline: boolean
  takes: (group: ConsoleGroup) => boolean
  showsChats: boolean
} | null> {
  const result = await db.query(
    `SELECT ch.last_poll_at > now() - $3::int * interval '1 second' AS online,
            ch.hello->'features' AS features
       FROM machines m
       LEFT JOIN connector_hosts ch ON ch.account_id = m.account_id AND ch.machine_id = m.machine_id
      WHERE m.account_id = $1 AND m.machine_id = $2 AND m.revoked_at IS NULL`,
    [accountId, machineId, HOST_ONLINE_WINDOW_SECONDS]
  )
  const row = result.rows[0]
  if (row === undefined) {
    return null
  }
  const features: readonly unknown[] = Array.isArray(row.features) ? row.features : []
  return {
    isOnline: row.online === true,
    takes: (group) => features.includes(CONSOLE_GROUP_FEATURES[group]),
    showsChats: features.includes(CONSOLE_CHAT_FEATURE)
  }
}

export type BotRow = Readonly<{
  machineId: string
  botId: string
  name: string
  agent: string
  paused: boolean
  handle: string | null
  purpose: string | null
  memberCount: number
  shareCount: number
  workspaceCount: number
}>

export async function listBots(db: Queryable, accountId: string): Promise<BotRow[]> {
  const result = await db.query(
    `SELECT machine_id, bot_id, record FROM host_bots
      WHERE account_id = $1 ORDER BY machine_id, bot_id LIMIT $2`,
    [accountId, BOT_LIMIT]
  )
  return result.rows.map((row) => {
    const record = asObject(row.record)
    const purpose = record.botPurpose
    return {
      machineId: asString(row.machine_id),
      botId: asString(row.bot_id),
      name: asString(record.name),
      agent: asString(record.agent),
      paused: record.paused === true,
      handle: asStringOrNull(record.handle),
      purpose:
        typeof purpose === 'string'
          ? purpose
          : typeof purpose === 'object' && purpose !== null && 'text' in purpose
            ? asString((purpose as { text?: unknown }).text)
            : null,
      memberCount: Array.isArray(record.members) ? record.members.length : 0,
      shareCount: Array.isArray(record.sharedWith) ? record.sharedWith.length : 0,
      workspaceCount: Array.isArray(record.sharedAppWorkspaces)
        ? record.sharedAppWorkspaces.length
        : 0
    }
  })
}

export type TriggerRow = Readonly<{
  machineId: string
  triggerId: string
  automationId: string
  source: string
  event: string
  rule: Record<string, unknown>
}>

export async function listTriggers(db: Queryable, accountId: string): Promise<TriggerRow[]> {
  const result = await db.query(
    `SELECT machine_id, trigger_id, automation_id, source, event, rule
       FROM host_triggers
      WHERE account_id = $1
      ORDER BY machine_id, source, event, trigger_id
      LIMIT $2`,
    [accountId, TRIGGER_LIMIT]
  )
  return result.rows.map((row) => {
    const { from, ...rule } = asObject(row.rule)
    return {
      machineId: asString(row.machine_id),
      triggerId: asString(row.trigger_id),
      automationId: asString(row.automation_id),
      source: asString(row.source),
      event: asString(row.event),
      // `from` names source user ids; show only how many, never the people.
      rule: { ...rule, fromCount: Array.isArray(from) ? from.length : 0 }
    }
  })
}

export type GitHubLinkRow = Readonly<{
  githubUserId: string
  login: string
  linkedAt: Date
}>

export type GitHubInstallationRow = Readonly<{
  installationId: string
  githubUserId: string
  targetType: string
  targetLogin: string
  suspendedAt: Date | null
  repositorySelection: string | null
  repositories: string[]
}>

export async function listGitHubLinks(db: Queryable, accountId: string): Promise<GitHubLinkRow[]> {
  const result = await db.query(
    `SELECT github_user_id, login, linked_at FROM github_links
      WHERE account_id = $1 ORDER BY linked_at LIMIT $2`,
    [accountId, GITHUB_LINK_LIMIT]
  )
  return result.rows.map((row) => ({
    githubUserId: String(row.github_user_id),
    login: asString(row.login),
    linkedAt: asDate(row.linked_at)
  }))
}

export async function listGitHubInstallations(
  db: Queryable,
  accountId: string
): Promise<GitHubInstallationRow[]> {
  const result = await db.query(
    `SELECT installation_id, github_user_id, target_type, target_login, suspended_at,
            repository_selection, repositories
       FROM github_installations
      WHERE account_id = $1
      ORDER BY target_login, installation_id
      LIMIT $2`,
    [accountId, GITHUB_INSTALLATION_LIMIT]
  )
  return result.rows.map((row) => ({
    installationId: String(row.installation_id),
    githubUserId: String(row.github_user_id),
    targetType: asString(row.target_type),
    targetLogin: asString(row.target_login),
    suspendedAt: asDateOrNull(row.suspended_at),
    repositorySelection: asStringOrNull(row.repository_selection),
    repositories: Array.isArray(row.repositories)
      ? row.repositories
          .map((entry) => asObject(entry))
          .map((entry) => asString(entry.fullName))
          .filter((name) => name.length > 0)
      : []
  }))
}

export type DeliveryBacklogRow = Readonly<{
  machineId: string
  openCount: number
  oldestOpenAt: Date | null
  expiredLast24h: number
  lastCreatedAt: Date | null
}>

export type DeliveryOutcomeRow = Readonly<{
  machineId: string
  conversationKey: string
  kind: string
  state: string
  payloadBytes: number
  createdAt: Date
  settledAt: Date | null
}>

export async function listDeliveryBacklog(
  db: Queryable,
  accountId: string
): Promise<DeliveryBacklogRow[]> {
  const result = await db.query(
    `SELECT machine_id,
            count(*) FILTER (WHERE state IN ('queued', 'received'))::int AS open_count,
            min(created_at) FILTER (WHERE state IN ('queued', 'received')) AS oldest_open_at,
            count(*) FILTER (
              WHERE state = 'expired' AND settled_at > now() - interval '24 hours'
            )::int AS expired_last_24h,
            max(created_at) AS last_created_at
       FROM deliveries
      WHERE account_id = $1
      GROUP BY machine_id
      ORDER BY machine_id
      LIMIT $2`,
    [accountId, DELIVERY_BACKLOG_LIMIT]
  )
  return result.rows.map((row) => ({
    machineId: asString(row.machine_id),
    openCount: asNumber(row.open_count),
    oldestOpenAt: asDateOrNull(row.oldest_open_at),
    expiredLast24h: asNumber(row.expired_last_24h),
    lastCreatedAt: asDateOrNull(row.last_created_at)
  }))
}

// Kind, state, times and a byte count only: payload and result are third-party content.
export async function listDeliveryOutcomes(
  db: Queryable,
  accountId: string
): Promise<DeliveryOutcomeRow[]> {
  const result = await db.query(
    `SELECT machine_id, conversation_key, kind, state, pg_column_size(payload) AS payload_bytes,
            created_at, settled_at
       FROM deliveries
      WHERE account_id = $1 AND state IN ('done', 'expired')
      ORDER BY COALESCE(settled_at, created_at) DESC
      LIMIT $2`,
    [accountId, DELIVERY_OUTCOME_LIMIT]
  )
  return result.rows.map((row) => ({
    machineId: asString(row.machine_id),
    conversationKey: asString(row.conversation_key),
    kind: asString(row.kind),
    state: asString(row.state),
    payloadBytes: asNumber(row.payload_bytes),
    createdAt: asDate(row.created_at),
    settledAt: asDateOrNull(row.settled_at)
  }))
}

export type ConsoleArtifactRow = Readonly<{
  slug: string
  title: string | null
  originalFileName: string | null
  sourceContentType: string
  byteSize: number
  currentVersion: number
  createdAt: Date
  updatedAt: Date
  expiresAt: Date
}>

export async function listConsoleArtifacts(
  db: Queryable,
  accountId: string
): Promise<ConsoleArtifactRow[]> {
  const result = await db.query(
    `SELECT slug, title, original_file_name, source_content_type, byte_size, current_version,
            created_at, updated_at, expires_at
       FROM artifacts
      WHERE account_id = $1 AND deleted_at IS NULL
      ORDER BY created_at DESC
      LIMIT $2`,
    [accountId, ARTIFACT_LIMIT]
  )
  return result.rows.map((row) => ({
    slug: asString(row.slug),
    title: asStringOrNull(row.title),
    originalFileName: asStringOrNull(row.original_file_name),
    sourceContentType: asString(row.source_content_type),
    byteSize: asNumber(row.byte_size),
    currentVersion: asNumber(row.current_version),
    createdAt: asDate(row.created_at),
    updatedAt: asDate(row.updated_at),
    expiresAt: asDate(row.expires_at)
  }))
}

export type AuditRow = Readonly<{ kind: string; createdAt: Date; machineId: string | null }>

// The column grant covers exactly kind, created_at, account_id and machine_id; `detail` is not readable.
export async function listAuditRows(db: Queryable, accountId: string): Promise<AuditRow[]> {
  const result = await db.query(
    `SELECT kind, created_at, machine_id FROM audit_events
      WHERE account_id = $1
      ORDER BY created_at DESC
      LIMIT $2`,
    [accountId, AUDIT_LIMIT]
  )
  return result.rows.map((row) => ({
    kind: asString(row.kind),
    createdAt: asDate(row.created_at),
    machineId: asStringOrNull(row.machine_id)
  }))
}

export type ArtifactSummary = Readonly<{ count: number; totalBytes: number }>

export async function summarizeArtifacts(
  db: Queryable,
  accountId: string
): Promise<ArtifactSummary> {
  const result = await db.query(
    `SELECT count(*)::int AS count, COALESCE(sum(byte_size), 0)::bigint AS total_bytes
       FROM artifacts
      WHERE account_id = $1 AND deleted_at IS NULL`,
    [accountId]
  )
  return {
    count: asNumber(result.rows[0]?.count),
    totalBytes: asNumber(result.rows[0]?.total_bytes)
  }
}
