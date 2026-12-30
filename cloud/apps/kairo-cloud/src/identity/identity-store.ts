import type { Queryable } from '../db/pool.js'

export type AccountRow = Readonly<{
  id: string
  email: string
  displayName: string | null
  passwordHash: string
  totpSecret: Buffer
  disabledAt: Date | null
  createdAt: Date
  lastLoginAt: Date | null
  totpLastStep: number | null
}>

export type AuthCodeRow = Readonly<{
  codeHash: Buffer
  accountId: string
  clientId: string
  codeChallenge: string
  redirectUri: string
  nonce: string | null
  state: string | null
  scope: string
  localProfileId: string | null
  expiresAt: Date
}>

export type RefreshTokenRow = Readonly<{
  id: string
  familyId: string
  accountId: string
  tokenCiphertext: Buffer
  createdAt: Date
  expiresAt: Date
  usedAt: Date | null
  successorId: string | null
  graceReplayedAt: Date | null
  familyCreatedAt: Date
  familyRevokedAt: Date | null
}>

export type MachineRow = Readonly<{
  id: string
  machineId: string
  revokedAt: Date | null
}>

export type HostKeyRow = Readonly<{ id: string; publicKey: string }>

const asDate = (value: unknown): Date => (value instanceof Date ? value : new Date(String(value)))
const asDateOrNull = (value: unknown): Date | null => (value === null ? null : asDate(value))
const asStringOrNull = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value)

function toAccount(row: Record<string, unknown>): AccountRow {
  return {
    id: String(row.id),
    email: String(row.email),
    displayName: asStringOrNull(row.display_name),
    passwordHash: String(row.password_hash),
    totpSecret: Buffer.from(row.totp_secret as Buffer),
    disabledAt: asDateOrNull(row.disabled_at),
    createdAt: asDate(row.created_at),
    lastLoginAt: asDateOrNull(row.last_login_at),
    totpLastStep:
      row.totp_last_step === null || row.totp_last_step === undefined
        ? null
        : Number(row.totp_last_step)
  }
}

const ACCOUNT_COLUMNS =
  'id, email, display_name, password_hash, totp_secret, disabled_at, created_at, last_login_at, totp_last_step'

export async function findAccountByEmail(db: Queryable, email: string): Promise<AccountRow | null> {
  const result = await db.query(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE email = $1`, [email])
  return result.rows[0] ? toAccount(result.rows[0]) : null
}

export async function findAccountById(db: Queryable, id: string): Promise<AccountRow | null> {
  const result = await db.query(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE id = $1`, [id])
  return result.rows[0] ? toAccount(result.rows[0]) : null
}

// Serialises per-account key-count and first-bind decisions; refreshed on every connector mint.
export async function lockAccount(tx: Queryable, id: string): Promise<boolean> {
  const result = await tx.query('SELECT id FROM accounts WHERE id = $1 FOR UPDATE', [id])
  return result.rows.length > 0
}

// True when `step` is newer than every step already accepted for the account.
export async function advanceTotpStep(
  db: Queryable,
  accountId: string,
  step: number
): Promise<boolean> {
  const result = await db.query(
    `UPDATE accounts SET totp_last_step = $2
      WHERE id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2)
      RETURNING id`,
    [accountId, step]
  )
  return result.rows.length > 0
}

export async function markAccountLogin(db: Queryable, id: string): Promise<void> {
  await db.query('UPDATE accounts SET last_login_at = now() WHERE id = $1', [id])
}

export async function updateDisplayName(
  db: Queryable,
  id: string,
  name: string | null
): Promise<void> {
  await db.query('UPDATE accounts SET display_name = $2 WHERE id = $1', [id, name])
}

export async function createAccount(
  db: Queryable,
  input: { email: string; passwordHash: string; totpSealed: Buffer }
): Promise<{ id: string; email: string }> {
  const result = await db.query(
    'INSERT INTO accounts (email, password_hash, totp_secret) VALUES ($1, $2, $3) RETURNING id, email',
    [input.email, input.passwordHash, input.totpSealed]
  )
  return { id: String(result.rows[0]?.id), email: String(result.rows[0]?.email) }
}

export async function updatePasswordHash(db: Queryable, id: string, hash: string): Promise<void> {
  await db.query('UPDATE accounts SET password_hash = $2 WHERE id = $1', [id, hash])
}

export async function disableAccount(db: Queryable, id: string): Promise<void> {
  await db.query('UPDATE accounts SET disabled_at = COALESCE(disabled_at, now()) WHERE id = $1', [
    id
  ])
}

export async function listAccounts(db: Queryable): Promise<
  {
    id: string
    email: string
    displayName: string | null
    // Null for the team that goes by the configured organization's name.
    team: string | null
    disabledAt: Date | null
    createdAt: Date
    lastLoginAt: Date | null
  }[]
> {
  const result = await db.query(
    `SELECT a.id, a.email, a.display_name, a.disabled_at, a.created_at, a.last_login_at, t.name AS team
       FROM accounts a
       LEFT JOIN team_members m ON m.account_id = a.id
       LEFT JOIN teams t ON t.id = m.team_id
      ORDER BY a.created_at`
  )
  return result.rows.map((row) => ({
    id: String(row.id),
    email: String(row.email),
    displayName: asStringOrNull(row.display_name),
    team: asStringOrNull(row.team),
    disabledAt: asDateOrNull(row.disabled_at),
    createdAt: asDate(row.created_at),
    lastLoginAt: asDateOrNull(row.last_login_at)
  }))
}

export async function insertAuthCode(
  db: Queryable,
  input: {
    codeHash: Buffer
    accountId: string
    clientId: string
    codeChallenge: string
    redirectUri: string
    nonce: string
    state: string
    scope: string
    localProfileId: string
    ttlSeconds: number
  }
): Promise<void> {
  await db.query(
    `INSERT INTO auth_codes
       (code_hash, account_id, client_id, code_challenge, redirect_uri, nonce, state, scope, local_profile_id, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now() + $10 * interval '1 second')`,
    [
      input.codeHash,
      input.accountId,
      input.clientId,
      input.codeChallenge,
      input.redirectUri,
      input.nonce,
      input.state,
      input.scope,
      input.localProfileId,
      input.ttlSeconds
    ]
  )
}

// One statement, so two concurrent redemptions cannot both see `consumed_at IS NULL`.
export async function consumeAuthCode(
  db: Queryable,
  codeHash: Buffer
): Promise<AuthCodeRow | null> {
  const result = await db.query(
    `UPDATE auth_codes
        SET consumed_at = now()
      WHERE code_hash = $1 AND consumed_at IS NULL AND expires_at > now()
      RETURNING code_hash, account_id, client_id, code_challenge, redirect_uri, nonce, state,
                scope, local_profile_id, expires_at`,
    [codeHash]
  )
  const row = result.rows[0]
  if (!row) {
    return null
  }
  return {
    codeHash: Buffer.from(row.code_hash as Buffer),
    accountId: String(row.account_id),
    clientId: String(row.client_id),
    codeChallenge: String(row.code_challenge),
    redirectUri: String(row.redirect_uri),
    nonce: asStringOrNull(row.nonce),
    state: asStringOrNull(row.state),
    scope: String(row.scope),
    localProfileId: asStringOrNull(row.local_profile_id),
    expiresAt: asDate(row.expires_at)
  }
}

export async function createSessionFamily(
  tx: Queryable,
  input: {
    accountId: string
    clientId: string
    // What a server called itself when it asked to join.
    machine: { label: string; platform: string } | null
    refreshTokenHash: Buffer
    refreshTokenCiphertext: Buffer
    refreshExpiresInSeconds: number
    accessJti: string
    accessExpiresAt: Date
    userAgent: string | null
    ip: string | null
  }
): Promise<{ familyId: string; refreshId: string; createdAt: Date }> {
  const family = await tx.query(
    `INSERT INTO session_families (account_id, client_id, machine_label, machine_platform)
     VALUES ($1, $2, $3, $4) RETURNING id, created_at`,
    [input.accountId, input.clientId, input.machine?.label ?? null, input.machine?.platform ?? null]
  )
  const familyId = String(family.rows[0]?.id)
  const createdAt = asDate(family.rows[0]?.created_at)

  const refresh = await tx.query(
    `INSERT INTO refresh_tokens (family_id, token_hash, token_ciphertext, expires_at)
     VALUES ($1, $2, $3, now() + $4 * interval '1 second')
     RETURNING id`,
    [familyId, input.refreshTokenHash, input.refreshTokenCiphertext, input.refreshExpiresInSeconds]
  )
  const refreshId = String(refresh.rows[0]?.id)

  await tx.query(
    `INSERT INTO sessions (account_id, family_id, access_jti, expires_at, user_agent, ip)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [input.accountId, familyId, input.accessJti, input.accessExpiresAt, input.userAgent, input.ip]
  )
  return { familyId, refreshId, createdAt }
}

export async function loadRefreshTokenForUpdate(
  tx: Queryable,
  tokenHash: Buffer
): Promise<RefreshTokenRow | null> {
  const result = await tx.query(
    `SELECT rt.id, rt.family_id, rt.token_ciphertext, rt.created_at, rt.expires_at, rt.used_at,
            rt.successor_id, rt.grace_replayed_at, sf.account_id, sf.created_at AS family_created_at,
            sf.revoked_at AS family_revoked_at
       FROM refresh_tokens rt
       JOIN session_families sf ON sf.id = rt.family_id
      WHERE rt.token_hash = $1
      FOR UPDATE OF rt`,
    [tokenHash]
  )
  return result.rows[0] ? toRefreshRow(result.rows[0]) : null
}

export async function loadRefreshTokenById(
  tx: Queryable,
  id: string
): Promise<RefreshTokenRow | null> {
  const result = await tx.query(
    `SELECT rt.id, rt.family_id, rt.token_ciphertext, rt.created_at, rt.expires_at, rt.used_at,
            rt.successor_id, rt.grace_replayed_at, sf.account_id, sf.created_at AS family_created_at,
            sf.revoked_at AS family_revoked_at
       FROM refresh_tokens rt
       JOIN session_families sf ON sf.id = rt.family_id
      WHERE rt.id = $1
      FOR UPDATE OF rt`,
    [id]
  )
  return result.rows[0] ? toRefreshRow(result.rows[0]) : null
}

function toRefreshRow(row: Record<string, unknown>): RefreshTokenRow {
  return {
    id: String(row.id),
    familyId: String(row.family_id),
    accountId: String(row.account_id),
    tokenCiphertext: Buffer.from(row.token_ciphertext as Buffer),
    createdAt: asDate(row.created_at),
    expiresAt: asDate(row.expires_at),
    usedAt: asDateOrNull(row.used_at),
    successorId: asStringOrNull(row.successor_id),
    graceReplayedAt: asDateOrNull(row.grace_replayed_at),
    familyCreatedAt: asDate(row.family_created_at),
    familyRevokedAt: asDateOrNull(row.family_revoked_at)
  }
}

export async function markRefreshUsed(tx: Queryable, id: string): Promise<void> {
  await tx.query('UPDATE refresh_tokens SET used_at = now() WHERE id = $1', [id])
}

export async function markGraceReplayed(tx: Queryable, id: string): Promise<void> {
  await tx.query('UPDATE refresh_tokens SET grace_replayed_at = now() WHERE id = $1', [id])
}

export async function insertRefreshToken(
  tx: Queryable,
  input: {
    familyId: string
    tokenHash: Buffer
    tokenCiphertext: Buffer
    expiresInSeconds: number
  }
): Promise<string> {
  const result = await tx.query(
    `INSERT INTO refresh_tokens (family_id, token_hash, token_ciphertext, expires_at)
     VALUES ($1, $2, $3, now() + $4 * interval '1 second')
     RETURNING id`,
    [input.familyId, input.tokenHash, input.tokenCiphertext, input.expiresInSeconds]
  )
  return String(result.rows[0]?.id)
}

export async function setRefreshSuccessor(
  tx: Queryable,
  id: string,
  successorId: string
): Promise<void> {
  await tx.query('UPDATE refresh_tokens SET successor_id = $2 WHERE id = $1', [id, successorId])
}

export async function touchSession(
  tx: Queryable,
  input: { familyId: string; accessJti: string; accessExpiresAt: Date }
): Promise<void> {
  // Only a token at least as new as the current one may become current (never an older replay).
  await tx.query(
    `UPDATE sessions
        SET access_jti = $2, expires_at = $3, last_used_at = now()
      WHERE family_id = $1 AND (expires_at IS NULL OR expires_at <= $3)`,
    [input.familyId, input.accessJti, input.accessExpiresAt]
  )
}

export async function findSessionForFamily(
  tx: Queryable,
  familyId: string
): Promise<{ userAgent: string | null; ip: string | null } | null> {
  const result = await tx.query('SELECT user_agent, ip FROM sessions WHERE family_id = $1', [
    familyId
  ])
  const row = result.rows[0]
  if (!row) {
    return null
  }
  return { userAgent: asStringOrNull(row.user_agent), ip: asStringOrNull(row.ip) }
}

export async function revokeFamily(tx: Queryable, familyId: string, reason: string): Promise<void> {
  await tx.query(
    `UPDATE session_families
        SET revoked_at = COALESCE(revoked_at, now()),
            revoked_reason = COALESCE(revoked_reason, $2)
      WHERE id = $1`,
    [familyId, reason]
  )
  await tx.query(
    'UPDATE sessions SET revoked_at = COALESCE(revoked_at, now()) WHERE family_id = $1',
    [familyId]
  )
}

export async function revokeFamiliesForAccount(
  tx: Queryable,
  accountId: string,
  reason: string
): Promise<void> {
  await tx.query(
    `UPDATE session_families
        SET revoked_at = COALESCE(revoked_at, now()),
            revoked_reason = COALESCE(revoked_reason, $2)
      WHERE account_id = $1`,
    [accountId, reason]
  )
  await tx.query(
    `UPDATE sessions SET revoked_at = COALESCE(revoked_at, now())
      WHERE account_id = $1`,
    [accountId]
  )
}

export type SignInRow = Readonly<{
  createdAt: Date
  machineId: string | null
  label: string | null
  platform: string | null
}>

/** Null once the sign-in ended, also when a revoke did it while this request was on its way. */
export async function lockSignIn(tx: Queryable, familyId: string): Promise<SignInRow | null> {
  const result = await tx.query(
    `SELECT created_at, machine_id, machine_label, machine_platform FROM session_families
      WHERE id = $1 AND revoked_at IS NULL FOR UPDATE`,
    [familyId]
  )
  const row = result.rows[0]
  return row
    ? {
        createdAt: asDate(row.created_at),
        machineId: asStringOrNull(row.machine_id),
        label: asStringOrNull(row.machine_label),
        platform: asStringOrNull(row.machine_platform)
      }
    : null
}

export async function tieSignIn(tx: Queryable, familyId: string, machineId: string): Promise<void> {
  await tx.query('UPDATE session_families SET machine_id = $2 WHERE id = $1', [familyId, machineId])
}

/**
 * Ends every sign-in of a machine. One from before sign-ins were tied to machines, which never
 * connected since, can't be told apart: then every sign-in that names no machine ends too.
 */
export async function revokeSignInsForMachine(
  tx: Queryable,
  accountId: string,
  machineId: string
): Promise<void> {
  const found = await tx.query(
    `SELECT id, machine_id FROM session_families
      WHERE account_id = $1 AND revoked_at IS NULL AND client_id <> 'kairo-console'
        AND (machine_id = $2 OR (machine_id IS NULL AND NOT EXISTS (
          SELECT 1 FROM session_families WHERE account_id = $1 AND machine_id = $2)))
      ORDER BY id FOR UPDATE`,
    [accountId, machineId]
  )
  for (const row of found.rows) {
    await revokeFamily(tx, String(row.id), 'machine_revoked')
  }
}

export async function findLiveRefreshForAccount(
  db: Queryable,
  tokenHash: Buffer,
  accountId: string
): Promise<RefreshTokenRow | null> {
  const result = await db.query(
    `SELECT rt.id, rt.family_id, rt.token_ciphertext, rt.created_at, rt.expires_at, rt.used_at,
            rt.successor_id, rt.grace_replayed_at, sf.account_id, sf.created_at AS family_created_at,
            sf.revoked_at AS family_revoked_at
       FROM refresh_tokens rt
       JOIN session_families sf ON sf.id = rt.family_id
      WHERE rt.token_hash = $1 AND sf.account_id = $2
        AND sf.revoked_at IS NULL AND rt.used_at IS NULL AND rt.expires_at > now()`,
    [tokenHash, accountId]
  )
  return result.rows[0] ? toRefreshRow(result.rows[0]) : null
}

export async function lockMachine(
  tx: Queryable,
  accountId: string,
  machineId: string
): Promise<MachineRow | null> {
  const result = await tx.query(
    'SELECT id, machine_id, revoked_at FROM machines WHERE account_id = $1 AND machine_id = $2 FOR UPDATE',
    [accountId, machineId]
  )
  const row = result.rows[0]
  if (!row) {
    return null
  }
  return {
    id: String(row.id),
    machineId: String(row.machine_id),
    revokedAt: asDateOrNull(row.revoked_at)
  }
}

export async function countLiveMachines(tx: Queryable, accountId: string): Promise<number> {
  const result = await tx.query(
    'SELECT count(*)::int AS count FROM machines WHERE account_id = $1 AND revoked_at IS NULL',
    [accountId]
  )
  return Number(result.rows[0]?.count ?? 0)
}

// Returns null when another transaction created the row first; the caller re-reads it under lock.
export async function insertMachine(
  tx: Queryable,
  accountId: string,
  machineId: string,
  metadata: { name?: string; platform?: string }
): Promise<MachineRow | null> {
  const result = await tx.query(
    `INSERT INTO machines (account_id, machine_id, name, platform)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (account_id, machine_id) DO NOTHING
     RETURNING id, machine_id, revoked_at`,
    [accountId, machineId, metadata.name ?? null, metadata.platform ?? null]
  )
  const row = result.rows[0]
  if (!row) {
    return null
  }
  return {
    id: String(row.id),
    machineId: String(row.machine_id),
    revokedAt: asDateOrNull(row.revoked_at)
  }
}

export async function reinstateMachine(
  tx: Queryable,
  accountId: string,
  machineId: string
): Promise<void> {
  await tx.query(
    'UPDATE machines SET revoked_at = NULL WHERE account_id = $1 AND machine_id = $2',
    [accountId, machineId]
  )
}

export async function touchMachine(
  tx: Queryable,
  accountId: string,
  machineId: string
): Promise<void> {
  await tx.query(
    `UPDATE machines SET last_seen_at = now() WHERE account_id = $1 AND machine_id = $2`,
    [accountId, machineId]
  )
}

export async function revokeMachinesForAccount(tx: Queryable, accountId: string): Promise<void> {
  await tx.query(
    'UPDATE machines SET revoked_at = COALESCE(revoked_at, now()) WHERE account_id = $1',
    [accountId]
  )
  await tx.query(
    `UPDATE host_keys SET revoked_at = COALESCE(revoked_at, now())
      WHERE account_id = $1 AND revoked_at IS NULL`,
    [accountId]
  )
}

// Returns false when the nonce was already spent. Committed separately so a later refusal cannot
// un-consume it.
export async function consumeHostProofNonce(
  db: Queryable,
  input: { nonce: string; accountId: string; machineId: string; ttlSeconds: number }
): Promise<boolean> {
  const result = await db.query(
    `INSERT INTO host_key_nonces (nonce, account_id, machine_id, expires_at)
     VALUES ($1, $2, $3, now() + $4 * interval '1 second')
     ON CONFLICT (nonce) DO NOTHING
     RETURNING nonce`,
    [input.nonce, input.accountId, input.machineId, input.ttlSeconds]
  )
  return result.rows.length > 0
}

export async function liveHostKeys(
  tx: Queryable,
  accountId: string,
  machineId: string
): Promise<HostKeyRow[]> {
  const result = await tx.query(
    `SELECT id, public_key FROM host_keys
      WHERE account_id = $1 AND machine_id = $2 AND revoked_at IS NULL
      ORDER BY created_at`,
    [accountId, machineId]
  )
  return result.rows.map((row) => ({ id: String(row.id), publicKey: String(row.public_key) }))
}

export async function countLiveHostKeys(tx: Queryable, accountId: string): Promise<number> {
  const result = await tx.query(
    'SELECT count(*)::int AS count FROM host_keys WHERE account_id = $1 AND revoked_at IS NULL',
    [accountId]
  )
  return Number(result.rows[0]?.count ?? 0)
}

// A key that was revoked earlier may be re-bound; it must not collide with the kept row.
export async function insertHostKey(
  tx: Queryable,
  input: { accountId: string; machineId: string; publicKey: string }
): Promise<string> {
  const result = await tx.query(
    `INSERT INTO host_keys (account_id, machine_id, public_key, last_used_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (account_id, machine_id, public_key)
       DO UPDATE SET revoked_at = NULL, last_used_at = now()
     RETURNING id`,
    [input.accountId, input.machineId, input.publicKey]
  )
  return String(result.rows[0]?.id)
}

export async function touchHostKey(tx: Queryable, id: string): Promise<void> {
  await tx.query('UPDATE host_keys SET last_used_at = now() WHERE id = $1', [id])
}

export async function revokeHostKeysForMachine(
  tx: Queryable,
  accountId: string,
  machineId: string
): Promise<void> {
  await tx.query(
    `UPDATE host_keys SET revoked_at = now()
      WHERE account_id = $1 AND machine_id = $2 AND revoked_at IS NULL`,
    [accountId, machineId]
  )
}

export async function insertAuditEvent(
  db: Queryable,
  input: {
    accountId: string | null
    machineId?: string | null
    kind: string
    detail?: Record<string, unknown>
  }
): Promise<void> {
  await db.query(
    'INSERT INTO audit_events (account_id, machine_id, kind, detail) VALUES ($1, $2, $3, $4::jsonb)',
    [input.accountId, input.machineId ?? null, input.kind, JSON.stringify(input.detail ?? {})]
  )
}
