import type { Queryable, Row } from '../db/pool.js'

export const REQUEST_ID = /^[A-Z2-9]{12}$/
export const REQUEST_TTL_SECONDS = 5 * 60
// An approval later than this could reach the server after it stopped waiting.
const APPROVAL_MARGIN_SECONDS = 10
// A server asks every few seconds, so its last question can come just after the end.
const COLLECT_GRACE_SECONDS = 60
export const MAX_WRONG_CODES = 5
export const POLL_SECONDS = 5
const REQUEST_RETENTION_DAYS = 1

export type NewServerRequest = Readonly<{
  id: string
  claimHash: Buffer
  userCode: string
  scope: string
  codeChallenge: string
  state: string
  nonce: string
  localProfileId: string
  machineLabel: string
  machinePlatform: string
  previousUserId: string | null
}>

export async function insertServerRequest(db: Queryable, input: NewServerRequest): Promise<void> {
  await db.query(
    `INSERT INTO server_sign_in_requests
       (id, claim_hash, user_code, scope, code_challenge, state, nonce, local_profile_id,
        machine_label, machine_platform, previous_user_id, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now() + $12::int * interval '1 second')`,
    [
      input.id,
      input.claimHash,
      input.userCode,
      input.scope,
      input.codeChallenge,
      input.state,
      input.nonce,
      input.localProfileId,
      input.machineLabel,
      input.machinePlatform,
      input.previousUserId,
      REQUEST_TTL_SECONDS
    ]
  )
}

export async function countOpenServerRequests(db: Queryable): Promise<number> {
  const result = await db.query(
    `SELECT count(*)::int AS count FROM server_sign_in_requests
      WHERE status = 'pending' AND expires_at > now()`
  )
  return Number(result.rows[0]?.count ?? 0)
}

/** Which of an account's own machines asked, where a sign-in that still stands says so. */
export type Confirmation = Readonly<{ accountId: string; machineName: string | null }>

export type OpenServerRequest = Readonly<{
  id: string
  userCode: string
  machineLabel: string
  machinePlatform: string
  previousUserId: string | null
  confirmation: Confirmation | null
}>

function toOpenRequest(row: Row): OpenServerRequest {
  return {
    id: String(row.id),
    userCode: String(row.user_code),
    machineLabel: String(row.machine_label),
    machinePlatform: String(row.machine_platform),
    previousUserId: row.previous_user_id === null ? null : String(row.previous_user_id),
    confirmation:
      row.confirming_account === null
        ? null
        : {
            accountId: String(row.confirming_account),
            machineName: row.confirming_machine === null ? null : String(row.confirming_machine)
          }
  }
}

/** Null once it was answered, cancelled or ran out: a page then says only that it is over. */
export async function findOpenServerRequest(
  db: Queryable,
  id: string
): Promise<OpenServerRequest | null> {
  const result = await db.query(
    `SELECT r.id, r.user_code, r.machine_label, r.machine_platform, r.previous_user_id,
            sf.account_id AS confirming_account,
            COALESCE(ch.hello->>'hostName', wr.host_name, m.name) AS confirming_machine
       FROM server_sign_in_requests r
       LEFT JOIN session_families sf ON sf.id = r.confirmed_by AND sf.revoked_at IS NULL
       LEFT JOIN machines m ON m.account_id = sf.account_id AND m.machine_id = sf.machine_id
       LEFT JOIN connector_hosts ch ON ch.account_id = m.account_id AND ch.machine_id = m.machine_id
       LEFT JOIN host_work_reports wr ON wr.account_id = m.account_id AND wr.machine_id = m.machine_id
      WHERE r.id = $1 AND r.status = 'pending'
        AND r.expires_at > now() + $2::int * interval '1 second'`,
    [id, APPROVAL_MARGIN_SECONDS]
  )
  return result.rows[0] ? toOpenRequest(result.rows[0]) : null
}

/** Settles an open request. False when something else already did, or it ran out. */
export async function answerServerRequest(
  tx: Queryable,
  { id, accountId, status }: { id: string; accountId: string; status: 'approved' | 'refused' }
): Promise<boolean> {
  const result = await tx.query(
    `UPDATE server_sign_in_requests SET status = $2, account_id = $3
      WHERE id = $1 AND status = 'pending'
        AND expires_at > now() + $4::int * interval '1 second'
      RETURNING id`,
    [id, status, accountId, APPROVAL_MARGIN_SECONDS]
  )
  return result.rows.length > 0
}

/** Counts a wrong code and says whether it closed the request. */
export async function countWrongCode(db: Queryable, id: string): Promise<boolean> {
  const result = await db.query(
    `UPDATE server_sign_in_requests
        SET wrong_codes = wrong_codes + 1,
            status = CASE WHEN wrong_codes + 1 >= $2 THEN 'refused' ELSE status END
      WHERE id = $1 AND status = 'pending'
      RETURNING status`,
    [id, MAX_WRONG_CODES]
  )
  return result.rows[0]?.status === 'refused'
}

/** The desktop has to know the code too, so naming a request it only saw a link to isn't enough. */
export async function confirmServerRequest(
  db: Queryable,
  { id, userCode, familyId }: { id: string; userCode: string; familyId: string }
): Promise<boolean> {
  const result = await db.query(
    `UPDATE server_sign_in_requests r SET confirmed_by = sf.id
       FROM session_families sf
      WHERE r.id = $1 AND r.user_code = $2 AND r.status = 'pending' AND r.expires_at > now()
        AND sf.id = $3 AND sf.client_id = 'orca-desktop' AND sf.revoked_at IS NULL
      RETURNING r.id`,
    [id, userCode, familyId]
  )
  return result.rows.length > 0
}

export async function cancelServerRequest(
  db: Queryable,
  { id, claimHash }: { id: string; claimHash: Buffer }
): Promise<void> {
  await db.query(
    `UPDATE server_sign_in_requests SET status = 'cancelled'
      WHERE id = $1 AND claim_hash = $2 AND status IN ('pending', 'approved')`,
    [id, claimHash]
  )
}

export type CollectedAnswer =
  | { kind: 'unknown' | 'pending' | 'too_soon' | 'refused' | 'over' }
  | {
      kind: 'approved'
      accountId: string
      codeChallenge: string
      scope: string
      state: string
      nonce: string
      localProfileId: string
    }

/** Hands an approval over once. The caller stores its code under `codeHash` in the same transaction. */
export async function collectServerAnswer(
  tx: Queryable,
  { id, claimHash, codeHash }: { id: string; claimHash: Buffer; codeHash: Buffer }
): Promise<CollectedAnswer> {
  const found = await tx.query(
    `SELECT status, account_id, code_challenge, scope, state, nonce, local_profile_id,
            expires_at <= now() AS ended,
            expires_at <= now() - $3::int * interval '1 second' AS uncollected,
            polled_at > now() - $4::int * interval '1 second' AS too_soon
       FROM server_sign_in_requests WHERE id = $1 AND claim_hash = $2 FOR UPDATE`,
    // One second of slack, for a server that keeps the pace exactly.
    [id, claimHash, COLLECT_GRACE_SECONDS, POLL_SECONDS - 1]
  )
  const row = found.rows[0]
  if (!row) {
    return { kind: 'unknown' }
  }
  if (row.status === 'refused') {
    return { kind: 'refused' }
  }
  if (row.status === 'pending' && row.ended !== true) {
    await tx.query('UPDATE server_sign_in_requests SET polled_at = now() WHERE id = $1', [id])
    return { kind: row.too_soon === true ? 'too_soon' : 'pending' }
  }
  if (row.status !== 'approved' || row.uncollected === true) {
    return { kind: 'over' }
  }
  await tx.query(
    `UPDATE server_sign_in_requests SET status = 'claimed', code_hash = $2 WHERE id = $1`,
    [id, codeHash]
  )
  return {
    kind: 'approved',
    accountId: String(row.account_id),
    codeChallenge: String(row.code_challenge),
    scope: String(row.scope),
    state: String(row.state),
    nonce: String(row.nonce),
    localProfileId: String(row.local_profile_id)
  }
}

/** What the server called itself, for the sign-in its code becomes. */
export async function machineOfServerCode(
  db: Queryable,
  codeHash: Buffer
): Promise<{ label: string; platform: string } | null> {
  const result = await db.query(
    'SELECT machine_label, machine_platform FROM server_sign_in_requests WHERE code_hash = $1',
    [codeHash]
  )
  const row = result.rows[0]
  return row ? { label: String(row.machine_label), platform: String(row.machine_platform) } : null
}

export async function pruneServerRequests(tx: Queryable): Promise<number> {
  const result = await tx.query(
    `DELETE FROM server_sign_in_requests WHERE expires_at < now() - $1::int * interval '1 day'`,
    [REQUEST_RETENTION_DAYS]
  )
  return result.rowCount ?? 0
}
