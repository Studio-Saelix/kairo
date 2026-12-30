import type { Database, Queryable, Row } from '../db/pool.js'
import { revokeHostKeysForMachine, revokeSignInsForMachine } from '../identity/identity-store.js'
import { dropConsoleActions } from '../actions/console-action-store.js'
import { forgetHostWork } from '../work/work-store.js'

// How long a replaced token stays usable for a request already in flight with the old cookie.
export const CONSOLE_TOKEN_GRACE_MS = 60_000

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
    `INSERT INTO session_families (account_id, client_id) VALUES ($1, 'kairo-console') RETURNING id`,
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
  }
): Promise<void> {
  await tx.query(
    `INSERT INTO console_sessions
       (account_id, family_id, token_hash, expires_at, user_agent)
     VALUES ($1, $2, $3, now() + ($4::int) * interval '1 second', $5)`,
    [input.accountId, input.familyId, input.tokenHash, input.ttlSeconds, input.userAgent]
  )
}

export type ConsoleSessionUse = Readonly<{
  session: ConsoleSessionRow
  // True only when this request minted a replacement token the caller must set as a cookie.
  rotated: boolean
}>

const LIVE_SESSION = `cs.revoked_at IS NULL
  AND sf.revoked_at IS NULL
  AND a.disabled_at IS NULL
  AND cs.expires_at > now()`

// Resolves one presentation against a locked row. Rotation is scheduled and a replaced hash stays
// acceptable for a fixed grace, so parallel requests carrying one cookie neither invalidate each
// other nor rotate twice. A past-grace replay is refused; the second one revokes the session.
export async function consumeConsoleSession(
  db: Database,
  input: {
    presentedTokenHash: Buffer
    nextTokenHash: Buffer
    maxAgeSeconds: number
    rotateAfterMs: number
    graceMs: number
  }
): Promise<ConsoleSessionUse | null> {
  return db.withTransaction(async (tx) => {
    const found = await tx.query(
      `SELECT cs.id, cs.account_id, cs.family_id, cs.created_at, cs.last_used_at, cs.expires_at,
              cs.user_agent, a.email, a.display_name,
              (cs.token_hash = $1) AS is_current,
              (cs.previous_token_hash = $1 AND cs.previous_token_valid_until > now()) AS in_grace,
              cs.token_issued_at <= now() - ($2::int) * interval '1 millisecond' AS rotate_due
         FROM console_sessions cs
         JOIN session_families sf ON sf.id = cs.family_id
         JOIN accounts a ON a.id = cs.account_id
        WHERE (cs.token_hash = $1 OR cs.previous_token_hash = $1)
          AND ${LIVE_SESSION}
          AND cs.created_at > now() - ($3::int) * interval '1 second'
        ORDER BY (cs.token_hash = $1) DESC
        LIMIT 1
        FOR UPDATE OF cs`,
      [input.presentedTokenHash, input.rotateAfterMs, input.maxAgeSeconds]
    )
    const row = found.rows[0]
    if (!row) {
      return null
    }

    if (row.is_current !== true && row.in_grace !== true) {
      // The presented value is the replaced token and its grace is over.
      await tx.query(
        `UPDATE console_sessions
            SET previous_replay_count = previous_replay_count + 1,
                revoked_at = CASE
                  WHEN previous_replay_count + 1 >= 2 THEN now()
                  ELSE revoked_at
                END
          WHERE id = $1`,
        [row.id]
      )
      return null
    }

    const rotates = row.is_current === true && row.rotate_due === true
    await (rotates
      ? tx.query(
          `UPDATE console_sessions
              SET token_hash = $2,
                  token_issued_at = now(),
                  previous_token_hash = token_hash,
                  previous_token_valid_until = now() + ($3::int) * interval '1 millisecond',
                  previous_replay_count = 0,
                  last_used_at = now()
            WHERE id = $1`,
          [row.id, input.nextTokenHash, input.graceMs]
        )
      : tx.query('UPDATE console_sessions SET last_used_at = now() WHERE id = $1', [row.id]))
    return { session: toSession(row), rotated: rotates }
  })
}

function toSession(row: Row): ConsoleSessionRow {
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

/** Whose console session a browser holds, for a page outside the console. It never renews the session. */
export async function findConsoleAccount(db: Queryable, tokenHash: Buffer): Promise<string | null> {
  const result = await db.query(
    `SELECT cs.account_id FROM console_sessions cs
       JOIN session_families sf ON sf.id = cs.family_id
       JOIN accounts a ON a.id = cs.account_id
      WHERE (cs.token_hash = $1
         OR (cs.previous_token_hash = $1 AND cs.previous_token_valid_until > now()))
        AND ${LIVE_SESSION}`,
    [tokenHash]
  )
  return result.rows[0] ? String(result.rows[0].account_id) : null
}

// For a held stream, which presents its cookie once and must still end with its session.
export async function isConsoleSessionLive(db: Queryable, id: string): Promise<boolean> {
  const result = await db.query(
    `SELECT 1 FROM console_sessions cs
       JOIN session_families sf ON sf.id = cs.family_id
       JOIN accounts a ON a.id = cs.account_id
      WHERE cs.id = $1 AND ${LIVE_SESSION}`,
    [id]
  )
  return result.rows.length > 0
}

export async function revokeConsoleSession(tx: Queryable, id: string): Promise<void> {
  await tx.query(
    'UPDATE console_sessions SET revoked_at = COALESCE(revoked_at, now()) WHERE id = $1',
    [id]
  )
}

// Resolve the target before a step-up code is spent, so a stale slug or id costs no TOTP.
export async function liveArtifactExists(
  db: Queryable,
  accountId: string,
  slug: string
): Promise<boolean> {
  const result = await db.query(
    'SELECT 1 FROM artifacts WHERE account_id = $1 AND slug = $2 AND deleted_at IS NULL',
    [accountId, slug]
  )
  return result.rows.length > 0
}

export async function liveMachineExists(
  db: Queryable,
  accountId: string,
  machineId: string
): Promise<boolean> {
  const result = await db.query(
    'SELECT 1 FROM machines WHERE account_id = $1 AND machine_id = $2 AND revoked_at IS NULL',
    [accountId, machineId]
  )
  return result.rows.length > 0
}

// Ends a machine: its connection, keys, sign-ins, what still waits for it and what it reported. False means it was missing or
// already revoked.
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
  if (result.rows.length === 0) {
    return false
  }
  await revokeHostKeysForMachine(tx, accountId, machineId)
  await revokeSignInsForMachine(tx, accountId, machineId)
  await dropConsoleActions(tx, { accountId, machineId }, 'revoked')
  await forgetHostWork(tx, { accountId, machineId })
  return true
}
