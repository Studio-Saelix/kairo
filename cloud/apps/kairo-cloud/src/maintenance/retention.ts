import type { Database, Queryable } from '../db/pool.js'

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
  auditEvents: number
}>

async function affected(
  tx: Queryable,
  sql: string,
  values?: readonly unknown[]
): Promise<number> {
  const result = await tx.query(sql, values)
  return result.rowCount ?? result.rows.length
}

// One-shot: expired one-use codes, expired refresh tokens (with their ciphertext), expired nonce
// rows and audit rows past the documented 90-day retention.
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
    // The runtime role has INSERT only on audit_events; this SECURITY DEFINER function does the prune.
    const audit = await tx.query('SELECT kairo_prune_audit_events(current_schema(), $1) AS count', [
      AUDIT_RETENTION_DAYS
    ])
    const auditEvents = Number(audit.rows[0]?.count ?? 0)
    return {
      authCodes,
      refreshTokens,
      tokenCiphertexts,
      hostKeyNonces,
      githubPendingLinks,
      webhookDeliveries,
      auditEvents
    }
  })
}
