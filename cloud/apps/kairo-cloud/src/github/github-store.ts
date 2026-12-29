import type { Database, Queryable } from '../db/pool.js'
import type { GitHubInstallation, GitHubUser } from './github-api.js'

export type PendingTrip = Readonly<{
  tripId: string
  accountId: string
  machineId: string
  loopbackPort: number | null
  loopbackNonce: string | null
  addAccess: { workspace?: string } | null
  stateHash: Buffer | null
  codeHash: Buffer | null
  accountLink: GitHubUser | null
  installations: readonly GitHubInstallation[] | null
  installationIds: readonly string[] | null
  expiresAt: Date
  consumedAt: Date | null
}>

export type GitHubLink = Readonly<{
  userId: string
  login: string
  name: string
  defaultBotId: string | null
  installations: readonly string[]
}>

export type GitHubInstallationRow = Readonly<{
  installationId: string
  githubUserId: string
  accountLogin: string
  repositories: readonly { fullName: string }[] | null
}>

export type NewPendingTrip = Readonly<{
  tripId: string
  accountId: string
  machineId: string
  loopbackPort: number | null
  loopbackNonce: string | null
  addAccess: { workspace?: string } | null
  expiresAt: Date
}>

const numericId = (value: unknown): string => String(value)
const optionalNumericId = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value)

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null

const accountLinkOf = (value: unknown): GitHubUser | null => {
  const record = asRecord(value)
  if (!record) {
    return null
  }
  if (typeof record.userId !== 'string' || typeof record.login !== 'string') {
    return null
  }
  return {
    id: record.userId,
    login: record.login,
    name: typeof record.name === 'string' ? record.name : '',
    email: typeof record.email === 'string' ? record.email : null
  }
}

const installationsOf = (value: unknown): GitHubInstallation[] | null => {
  if (!Array.isArray(value)) {
    return null
  }
  return value.flatMap((entry) => {
    const record = asRecord(entry)
    if (!record) {
      return []
    }
    if (typeof record.installationId !== 'string' || typeof record.accountLogin !== 'string') {
      return []
    }
    return [
      {
        installationId: record.installationId,
        accountLogin: record.accountLogin,
        accountType: typeof record.accountType === 'string' ? record.accountType : 'User'
      }
    ]
  })
}

const addAccessOf = (value: unknown): { workspace?: string } | null => {
  const record = asRecord(value)
  if (!record) {
    return null
  }
  return typeof record.workspace === 'string' ? { workspace: record.workspace } : {}
}

function tripOf(row: Record<string, unknown>): PendingTrip {
  const link = accountLinkOf(row.account_link)
  return {
    tripId: String(row.trip_id),
    accountId: String(row.account_id),
    machineId: String(row.machine_id),
    loopbackPort:
      row.loopback_port === null || row.loopback_port === undefined
        ? null
        : Number(row.loopback_port),
    loopbackNonce: typeof row.loopback_nonce === 'string' ? row.loopback_nonce : null,
    addAccess: addAccessOf(row.add_access),
    stateHash: Buffer.isBuffer(row.state_hash) ? row.state_hash : null,
    codeHash: Buffer.isBuffer(row.code_hash) ? row.code_hash : null,
    accountLink: link,
    installations: installationsOf(row.installation_details),
    installationIds: Array.isArray(row.installation_ids)
      ? row.installation_ids.map(numericId)
      : null,
    expiresAt: row.expires_at as Date,
    consumedAt: row.consumed_at === null ? null : (row.consumed_at as Date)
  }
}

const LIVE_TRIP = `
  p.consumed_at IS NULL
  AND p.code_hash IS NULL
  AND p.expires_at > now()
  AND a.disabled_at IS NULL
  AND m.revoked_at IS NULL`

export async function insertPendingTrip(db: Queryable, trip: NewPendingTrip): Promise<void> {
  await db.query(
    `INSERT INTO github_pending_links
       (trip_id, account_id, machine_id, loopback_port, loopback_nonce, add_access, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
    [
      trip.tripId,
      trip.accountId,
      trip.machineId,
      trip.loopbackPort,
      trip.loopbackNonce,
      trip.addAccess === null ? null : JSON.stringify(trip.addAccess),
      trip.expiresAt
    ]
  )
}

export async function findTripForStart(db: Queryable, tripId: string): Promise<PendingTrip | null> {
  const result = await db.query(
    `SELECT p.*
       FROM github_pending_links p
       JOIN accounts a ON a.id = p.account_id
       JOIN machines m ON m.account_id = p.account_id AND m.machine_id = p.machine_id
      WHERE p.trip_id = $1 AND ${LIVE_TRIP}`,
    [tripId]
  )
  return result.rows[0] ? tripOf(result.rows[0]) : null
}

export async function setTripState(
  db: Queryable,
  tripId: string,
  stateHash: Buffer
): Promise<boolean> {
  const result = await db.query(
    `UPDATE github_pending_links p
        SET state_hash = $2
       FROM accounts a, machines m
      WHERE p.trip_id = $1
        AND p.state_hash IS NULL
        AND a.id = p.account_id
        AND m.account_id = p.account_id AND m.machine_id = p.machine_id
        AND ${LIVE_TRIP}`,
    [tripId, stateHash]
  )
  return (result.rowCount ?? 0) > 0
}

// Claiming a callback's trip nulls its state hash atomically, so a replayed callback finds nothing
// before the code exchange starts.
export async function claimTripByState(
  db: Queryable,
  stateHash: Buffer
): Promise<PendingTrip | null> {
  const result = await db.query(
    `UPDATE github_pending_links p
        SET state_hash = NULL
       FROM accounts a, machines m
      WHERE p.state_hash = $1
        AND a.id = p.account_id
        AND m.account_id = p.account_id AND m.machine_id = p.machine_id
        AND ${LIVE_TRIP}
      RETURNING p.*`,
    [stateHash]
  )
  return result.rows[0] ? tripOf(result.rows[0]) : null
}

export async function completeTrip(
  db: Queryable,
  input: {
    tripId: string
    codeHash: Buffer
    user: GitHubUser
    installations: readonly GitHubInstallation[]
  }
): Promise<boolean> {
  const result = await db.query(
    `UPDATE github_pending_links
        SET code_hash = $2,
            account_link = $3::jsonb,
            installation_ids = $4::bigint[],
            installation_details = $5::jsonb,
            -- The redeem window starts once the identity is known, not when the browser started.
            expires_at = now() + interval '10 minutes'
      WHERE trip_id = $1
        AND code_hash IS NULL
        AND consumed_at IS NULL
        AND expires_at > now()`,
    [
      input.tripId,
      input.codeHash,
      JSON.stringify({
        userId: input.user.id,
        login: input.user.login,
        name: input.user.name,
        ...(input.user.email === null ? {} : { email: input.user.email })
      }),
      input.installations.map((installation) => installation.installationId),
      JSON.stringify(input.installations)
    ]
  )
  return (result.rowCount ?? 0) > 0
}

export type RedeemResult =
  | { kind: 'ok'; trip: PendingTrip }
  | { kind: 'wrong_account' }
  | { kind: 'expired' }

// Spends the code, writes the link and its installations and deletes the pending row together, so a
// crash cannot leave a code spent without the link it proved.
export async function redeemTrip(
  db: Database,
  input: { codeHash: Buffer; accountId: string; machineId: string }
): Promise<RedeemResult> {
  return db.withTransaction(async (tx) => {
    const meta = await tx.query(
      `SELECT account_id, machine_id, consumed_at, expires_at
         FROM github_pending_links WHERE code_hash = $1`,
      [input.codeHash]
    )
    const row = meta.rows[0]
    if (!row) {
      return { kind: 'expired' }
    }
    if (String(row.account_id) !== input.accountId || String(row.machine_id) !== input.machineId) {
      return { kind: 'wrong_account' }
    }
    const claimed = await tx.query(
      `UPDATE github_pending_links
          SET consumed_at = now()
        WHERE code_hash = $1
          AND account_id = $2
          AND machine_id = $3
          AND consumed_at IS NULL
          AND expires_at > now()
        RETURNING *`,
      [input.codeHash, input.accountId, input.machineId]
    )
    const tripRow = claimed.rows[0]
    if (!tripRow) {
      return { kind: 'expired' }
    }
    const trip = tripOf(tripRow)
    const user = trip.accountLink
    if (!user) {
      return { kind: 'expired' }
    }

    await tx.query(
      `INSERT INTO github_links (account_id, github_user_id, login, name, email)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (account_id, github_user_id) DO UPDATE
         SET login = EXCLUDED.login, name = EXCLUDED.name, email = EXCLUDED.email`,
      [input.accountId, user.id, user.login, user.name, user.email]
    )

    await tx.query(
      'DELETE FROM github_installations WHERE account_id = $1 AND github_user_id = $2',
      [input.accountId, user.id]
    )
    for (const installation of trip.installations ?? []) {
      await tx.query(
        `INSERT INTO github_installations
           (installation_id, account_id, target_type, target_login, github_user_id)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (installation_id, account_id, github_user_id) DO UPDATE
           SET target_type = EXCLUDED.target_type, target_login = EXCLUDED.target_login`,
        [
          installation.installationId,
          input.accountId,
          installation.accountType === 'Organization' ? 'Organization' : 'User',
          installation.accountLogin,
          user.id
        ]
      )
    }

    await tx.query('DELETE FROM github_pending_links WHERE trip_id = $1', [trip.tripId])
    return { kind: 'ok', trip }
  })
}

export async function loadLinks(
  db: Queryable,
  accountId: string
): Promise<{ links: GitHubLink[]; installations: GitHubInstallationRow[] }> {
  const links = await db.query(
    `SELECT github_user_id, login, name, default_bot_id
       FROM github_links
      WHERE account_id = $1
      ORDER BY linked_at ASC, github_user_id ASC`,
    [accountId]
  )
  const installations = await db.query(
    `SELECT installation_id, github_user_id, target_login, repositories
       FROM github_installations
      WHERE account_id = $1
      ORDER BY installation_id ASC, github_user_id ASC`,
    [accountId]
  )
  const byUser = new Map<string, string[]>()
  for (const row of installations.rows) {
    const userId = String(row.github_user_id)
    const list = byUser.get(userId) ?? []
    list.push(numericId(row.installation_id))
    byUser.set(userId, list)
  }
  return {
    links: links.rows.map((row) => {
      const userId = String(row.github_user_id)
      return {
        userId,
        login: String(row.login),
        name: typeof row.name === 'string' ? row.name : '',
        defaultBotId: typeof row.default_bot_id === 'string' ? row.default_bot_id : null,
        installations: byUser.get(userId) ?? []
      }
    }),
    installations: installations.rows.map((row) => ({
      installationId: numericId(row.installation_id),
      githubUserId: String(row.github_user_id),
      accountLogin: String(row.target_login),
      repositories: Array.isArray(row.repositories)
        ? (row.repositories as { fullName: string }[])
        : null
    }))
  }
}

export async function unlinkGitHub(
  db: Database,
  accountId: string,
  userId: string | null
): Promise<string | null> {
  return db.withTransaction(async (tx) => {
    const link = await tx.query(
      `SELECT github_user_id FROM github_links
        WHERE account_id = $1 ${userId === null ? '' : 'AND github_user_id = $2'}
        ORDER BY linked_at ASC, github_user_id ASC
        LIMIT 1
        FOR UPDATE`,
      userId === null ? [accountId] : [accountId, userId]
    )
    const row = link.rows[0]
    if (!row) {
      return null
    }
    const target = String(row.github_user_id)
    await tx.query(
      'DELETE FROM github_installations WHERE account_id = $1 AND github_user_id = $2',
      [accountId, target]
    )
    await tx.query('DELETE FROM github_links WHERE account_id = $1 AND github_user_id = $2', [
      accountId,
      target
    ])
    return target
  })
}

export async function setDefaultBot(
  db: Database,
  accountId: string,
  userId: string | null,
  botId: string | null
): Promise<boolean> {
  return db.withTransaction(async (tx) => {
    const link = await tx.query(
      `SELECT github_user_id FROM github_links
        WHERE account_id = $1 ${userId === null ? '' : 'AND github_user_id = $2'}
        ORDER BY linked_at ASC, github_user_id ASC
        LIMIT 1
        FOR UPDATE`,
      userId === null ? [accountId] : [accountId, userId]
    )
    const row = link.rows[0]
    if (!row) {
      return false
    }
    await tx.query(
      'UPDATE github_links SET default_bot_id = $3 WHERE account_id = $1 AND github_user_id = $2',
      [accountId, String(row.github_user_id), botId]
    )
    return true
  })
}

export async function loadAppBotUserId(db: Queryable): Promise<string | null> {
  const result = await db.query('SELECT app_bot_user_id FROM github_app_settings WHERE singleton')
  return optionalNumericId(result.rows[0]?.app_bot_user_id)
}

export async function storeAppBotUserId(db: Queryable, botUserId: string): Promise<void> {
  await db.query(
    `INSERT INTO github_app_settings (singleton, app_bot_user_id)
     VALUES (true, $1)
     ON CONFLICT (singleton) DO UPDATE
       SET app_bot_user_id = EXCLUDED.app_bot_user_id, updated_at = now()`,
    [botUserId]
  )
}
