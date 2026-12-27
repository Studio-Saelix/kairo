import type { Database, Queryable } from '../db/pool.js'
import { pruneServerRequests } from '../identity/server-sign-in-store.js'
import { WORK_RETENTION_DAYS } from '../work/work-store.js'

// The only place the audit retention is defined. Nothing outside this module supplies a number.
export const AUDIT_RETENTION_DAYS = 90
// A used token's ciphertext is only needed for the 60 s grace; keep a small margin.
export const TOKEN_CIPHERTEXT_GRACE_MINUTES = 2

export type RetentionCounts = Readonly<{
  authCodes: number
  refreshTokens: number
  tokenCiphertexts: number
  hostKeyNonces: number
  githubPendingLinks: number
  webhookDeliveries: number
  consoleSessions: number
  closedWork: number
  serverRequests: number
}>

export type MaintenanceCounts = RetentionCounts & Readonly<{ auditEvents: number }>

async function affected(
  tx: Queryable,
  sql: string,
  values?: readonly unknown[]
): Promise<number> {
  const result = await tx.query(sql, values)
  return result.rowCount ?? result.rows.length
}

// Runs as the app role on its daily interval: expired one-use codes, expired refresh tokens (with
// their ciphertext), expired nonce rows, expired pending links, old webhook dedupe rows and closed work. It never
// touches audit_events, which the app role may only append to.
export async function runRetention(db: Database): Promise<RetentionCounts> {
  return db.withTransaction(async (tx) => {
    const authCodes = await affected(tx, 'DELETE FROM auth_codes WHERE expires_at < now()')
    const tokenCiphertexts = await affected(
      tx,
      `UPDATE refresh_tokens SET token_ciphertext = ''::bytea
        WHERE used_at IS NOT NULL
          AND used_at < now() - $1 * interval '1 minute'
          AND octet_length(token_ciphertext) > 0`,
      [TOKEN_CIPHERTEXT_GRACE_MINUTES]
    )
    const refreshTokens = await affected(tx, 'DELETE FROM refresh_tokens WHERE expires_at < now()')
    const hostKeyNonces = await affected(tx, 'DELETE FROM host_key_nonces WHERE expires_at < now()')
    const githubPendingLinks = await affected(
      tx,
      'DELETE FROM github_pending_links WHERE expires_at < now()'
    )
    const webhookDeliveries = await affected(
      tx,
      `DELETE FROM webhook_deliveries WHERE received_at < now() - interval '30 days'`
    )
    // Expired or revoked browser sessions accumulate forever otherwise; no IP is stored at all.
    const consoleSessions = await affected(
      tx,
      'DELETE FROM console_sessions WHERE expires_at < now() OR revoked_at IS NOT NULL'
    )
    const closedWork = await affected(
      tx,
      `DELETE FROM host_work WHERE closed_at < now() - $1 * interval '1 day'`,
      [WORK_RETENTION_DAYS]
    )
    const serverRequests = await pruneServerRequests(tx)
    return {
      authCodes,
      refreshTokens,
      tokenCiphertexts,
      hostKeyNonces,
      githubPendingLinks,
      webhookDeliveries,
      consoleSessions,
      closedWork,
      serverRequests
    }
  })
}

// Owner-only: audit rows are append-only for the runtime role, so this must run with the owner
// credential from the maintenance one-shot. The app's interval never calls it.
export async function runAuditRetention(db: Database): Promise<number> {
  return db.withTransaction((tx) =>
    affected(tx, `DELETE FROM audit_events WHERE created_at < now() - $1 * interval '1 day'`, [
      AUDIT_RETENTION_DAYS
    ])
  )
}

export async function runMaintenance(db: Database): Promise<MaintenanceCounts> {
  return { ...(await runRetention(db)), auditEvents: await runAuditRetention(db) }
}
