import type { Queryable } from '../db/pool.js'

export type ConsoleSessionRow = Readonly<{
  id: string
  accountId: string
  familyId: string
  email: string
  displayName: string | null
  createdAt: Date
  lastUsedAt: Date
  expiresAt: Date
  userAgent: string | null
}>

const asDate = (value: unknown): Date => (value instanceof Date ? value : new Date(String(value)))
const asStringOrNull = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value)

export async function insertConsoleFamily(tx: Queryable, accountId: string): Promise<string> {
  const result = await tx.query(
    'INSERT INTO session_families (account_id) VALUES ($1) RETURNING id',
    [accountId]
  )
  return String(result.rows[0]?.id)
}

export async function insertConsoleSession(
  tx: Queryable,
  input: {
    accountId: string
    familyId: string
    tokenHash: Buffer
    ttlSeconds: number
    userAgent: string | null
    ip: string | null
  }
): Promise<void> {
  await tx.query(
    `INSERT INTO console_sessions
       (account_id, family_id, token_hash, expires_at, user_agent, ip)
     VALUES ($1, $2, $3, now() + ($4::int) * interval '1 second', $5, $6)`,
    [input.accountId, input.familyId, input.tokenHash, input.ttlSeconds, input.userAgent, input.ip]
  )
}

// One statement validates the whole chain and slides last_used_at: a revoked family, a disabled
// account, an expired row or one older than the absolute max age all return no row.
export async function loadLiveConsoleSession(
  db: Queryable,
  tokenHash: Buffer,
  maxAgeSeconds: number
): Promise<ConsoleSessionRow | null> {
  const result = await db.query(
    `UPDATE console_sessions cs
        SET last_used_at = now()
       FROM session_families sf, accounts a
      WHERE cs.token_hash = $1
        AND sf.id = cs.family_id
        AND a.id = cs.account_id
        AND cs.revoked_at IS NULL
        AND sf.revoked_at IS NULL
        AND a.disabled_at IS NULL
        AND cs.expires_at > now()
        AND cs.created_at > now() - ($2::int) * interval '1 second'
      RETURNING cs.id, cs.account_id, cs.family_id, cs.created_at, cs.last_used_at, cs.expires_at,
                cs.user_agent, a.email, a.display_name`,
    [tokenHash, maxAgeSeconds]
  )
  const row = result.rows[0]
  if (!row) return null
  return {
    id: String(row.id),
    accountId: String(row.account_id),
    familyId: String(row.family_id),
    email: String(row.email),
    displayName: asStringOrNull(row.display_name),
    createdAt: asDate(row.created_at),
    lastUsedAt: asDate(row.last_used_at),
    expiresAt: asDate(row.expires_at),
    userAgent: asStringOrNull(row.user_agent)
  }
}

export async function revokeConsoleSession(tx: Queryable, id: string): Promise<void> {
  await tx.query(
    'UPDATE console_sessions SET revoked_at = COALESCE(revoked_at, now()) WHERE id = $1',
    [id]
  )
}

// Sets machines.revoked_at once; false means it was missing or already revoked. The caller revokes
// the machine's host keys in the same transaction.
export async function revokeMachine(
  tx: Queryable,
  accountId: string,
  machineId: string
): Promise<boolean> {
  const result = await tx.query(
    `UPDATE machines SET revoked_at = now()
      WHERE account_id = $1 AND machine_id = $2 AND revoked_at IS NULL
      RETURNING id`,
    [accountId, machineId]
  )
  return result.rows.length > 0
}
