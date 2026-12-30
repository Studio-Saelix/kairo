import type { Queryable, Row } from '../db/pool.js'

export type SkillPackageRow = Readonly<{
  id: string
  accountId: string
  name: string
  description: string
  createdAt: Date
  deletedAt: Date | null
}>

export type SkillVersionRow = Readonly<{
  id: string
  packageId: string
  archiveSha256: string
  compressedBytes: number
  packageDigest: string
  manifest: unknown
  releaseNotes: string
  storageKey: string
  createdAt: Date
}>

export type SkillUploadState = 'pending' | 'finalized' | 'failed' | 'expired'

export type SkillUploadRow = Readonly<{
  id: string
  accountId: string
  expectedSha256: string
  expectedBytes: number
  quarantineKey: string
  receivedAt: Date | null
  receivedBytes: number | null
  expiresAt: Date
  state: SkillUploadState
  failureCode: string | null
}>

export type SkillShareRow = Readonly<{
  id: string
  packageId: string
  pinnedVersionId: string | null
  createdAt: Date
  revokedAt: Date | null
  url: string
}>

const PACKAGE_COLUMNS = 'id, account_id, name, description, created_at, deleted_at'
const VERSION_COLUMNS = `id, package_id, archive_sha256, compressed_bytes, package_digest, manifest,
  release_notes, storage_key, created_at`
const UPLOAD_COLUMNS = `id, account_id, expected_sha256, expected_bytes, quarantine_key, received_at,
  received_bytes, expires_at, state, failure_code`
const SHARE_COLUMNS = 'id, package_id, pinned_version_id, created_at, revoked_at, url'

const asDate = (value: unknown): Date => new Date(String(value))
const asNullableDate = (value: unknown): Date | null =>
  value === null || value === undefined ? null : asDate(value)
const asText = (value: unknown): string => String(value)

function asPackage(row: Row): SkillPackageRow {
  return {
    id: asText(row.id),
    accountId: asText(row.account_id),
    name: asText(row.name),
    description: asText(row.description),
    createdAt: asDate(row.created_at),
    deletedAt: asNullableDate(row.deleted_at)
  }
}

function asVersion(row: Row): SkillVersionRow {
  return {
    id: asText(row.id),
    packageId: asText(row.package_id),
    archiveSha256: asText(row.archive_sha256),
    compressedBytes: Number(row.compressed_bytes),
    packageDigest: asText(row.package_digest),
    manifest: row.manifest,
    releaseNotes: asText(row.release_notes),
    storageKey: asText(row.storage_key),
    createdAt: asDate(row.created_at)
  }
}

function asUpload(row: Row): SkillUploadRow {
  return {
    id: asText(row.id),
    accountId: asText(row.account_id),
    expectedSha256: asText(row.expected_sha256),
    expectedBytes: Number(row.expected_bytes),
    quarantineKey: asText(row.quarantine_key),
    receivedAt: asNullableDate(row.received_at),
    receivedBytes:
      row.received_bytes === null || row.received_bytes === undefined
        ? null
        : Number(row.received_bytes),
    expiresAt: asDate(row.expires_at),
    state: asText(row.state) as SkillUploadState,
    failureCode:
      row.failure_code === null || row.failure_code === undefined ? null : asText(row.failure_code)
  }
}

function asShare(row: Row): SkillShareRow {
  return {
    id: asText(row.id),
    packageId: asText(row.package_id),
    pinnedVersionId:
      row.pinned_version_id === null || row.pinned_version_id === undefined
        ? null
        : asText(row.pinned_version_id),
    createdAt: asDate(row.created_at),
    revokedAt: asNullableDate(row.revoked_at),
    url: asText(row.url)
  }
}

export async function findLivePackageByName(
  db: Queryable,
  accountId: string,
  name: string,
  options: { lock?: boolean } = {}
): Promise<SkillPackageRow | null> {
  const result = await db.query(
    `SELECT ${PACKAGE_COLUMNS} FROM skill_packages
      WHERE account_id = $1 AND name = $2 AND deleted_at IS NULL
      ${options.lock === true ? 'FOR UPDATE' : ''}`,
    [accountId, name]
  )
  const row = result.rows[0]
  return row === undefined ? null : asPackage(row)
}

export async function findPackageById(db: Queryable, id: string): Promise<SkillPackageRow | null> {
  const result = await db.query(`SELECT ${PACKAGE_COLUMNS} FROM skill_packages WHERE id = $1`, [id])
  const row = result.rows[0]
  return row === undefined ? null : asPackage(row)
}

export async function findOwnedLivePackage(
  db: Queryable,
  accountId: string,
  id: string,
  options: { lock?: boolean } = {}
): Promise<SkillPackageRow | null> {
  const result = await db.query(
    `SELECT ${PACKAGE_COLUMNS} FROM skill_packages
      WHERE id = $1 AND account_id = $2 AND deleted_at IS NULL
      ${options.lock === true ? 'FOR UPDATE' : ''}`,
    [id, accountId]
  )
  const row = result.rows[0]
  return row === undefined ? null : asPackage(row)
}

const LOCK_MODE = { update: 'FOR UPDATE', share: 'FOR SHARE' } as const

// Grant issuance takes the package row FOR SHARE; a delete takes it FOR UPDATE, so the two
// serialize and a grant can never be minted after the package is tombstoned.
export async function lockOwnedPackage(
  db: Queryable,
  accountId: string,
  id: string,
  mode: keyof typeof LOCK_MODE
): Promise<SkillPackageRow | null> {
  const result = await db.query(
    `SELECT ${PACKAGE_COLUMNS} FROM skill_packages
      WHERE id = $1 AND account_id = $2 AND deleted_at IS NULL
      ${LOCK_MODE[mode]}`,
    [id, accountId]
  )
  const row = result.rows[0]
  return row === undefined ? null : asPackage(row)
}

export async function lockPackageById(
  db: Queryable,
  id: string,
  mode: keyof typeof LOCK_MODE
): Promise<SkillPackageRow | null> {
  const result = await db.query(
    `SELECT ${PACKAGE_COLUMNS} FROM skill_packages WHERE id = $1 ${LOCK_MODE[mode]}`,
    [id]
  )
  const row = result.rows[0]
  return row === undefined ? null : asPackage(row)
}

// The share row is locked even when revoked, so the caller decides under the lock.
export async function lockShare(db: Queryable, id: string): Promise<SkillShareRow | null> {
  const result = await db.query(
    `SELECT ${SHARE_COLUMNS} FROM skill_shares WHERE id = $1 FOR SHARE`,
    [id]
  )
  const row = result.rows[0]
  return row === undefined ? null : asShare(row)
}

export async function insertPackage(
  tx: Queryable,
  input: { id: string; accountId: string; name: string; description: string }
): Promise<SkillPackageRow> {
  const result = await tx.query(
    `INSERT INTO skill_packages (id, account_id, name, description)
     VALUES ($1, $2, $3, $4)
     RETURNING ${PACKAGE_COLUMNS}`,
    [input.id, input.accountId, input.name, input.description]
  )
  return asPackage(result.rows[0] as Row)
}

export async function listVersions(db: Queryable, packageId: string): Promise<SkillVersionRow[]> {
  const result = await db.query(
    `SELECT ${VERSION_COLUMNS} FROM skill_package_versions
      WHERE package_id = $1
      ORDER BY created_at DESC, id DESC`,
    [packageId]
  )
  return result.rows.map(asVersion)
}

export async function findVersion(
  db: Queryable,
  packageId: string,
  versionId: string
): Promise<SkillVersionRow | null> {
  const result = await db.query(
    `SELECT ${VERSION_COLUMNS} FROM skill_package_versions WHERE id = $1 AND package_id = $2`,
    [versionId, packageId]
  )
  const row = result.rows[0]
  return row === undefined ? null : asVersion(row)
}

export async function findVersionById(db: Queryable, id: string): Promise<SkillVersionRow | null> {
  const result = await db.query(
    `SELECT ${VERSION_COLUMNS} FROM skill_package_versions WHERE id = $1`,
    [id]
  )
  const row = result.rows[0]
  return row === undefined ? null : asVersion(row)
}

export async function findVersionByArchive(
  db: Queryable,
  packageId: string,
  archiveSha256: string
): Promise<SkillVersionRow | null> {
  const result = await db.query(
    `SELECT ${VERSION_COLUMNS} FROM skill_package_versions
      WHERE package_id = $1 AND archive_sha256 = $2`,
    [packageId, archiveSha256]
  )
  const row = result.rows[0]
  return row === undefined ? null : asVersion(row)
}

export async function insertVersion(
  tx: Queryable,
  input: {
    id: string
    packageId: string
    archiveSha256: string
    compressedBytes: number
    packageDigest: string
    manifest: unknown
    releaseNotes: string
    storageKey: string
  }
): Promise<SkillVersionRow> {
  const result = await tx.query(
    `INSERT INTO skill_package_versions
       (id, package_id, archive_sha256, compressed_bytes, package_digest, manifest,
        release_notes, storage_key)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
     RETURNING ${VERSION_COLUMNS}`,
    [
      input.id,
      input.packageId,
      input.archiveSha256,
      input.compressedBytes,
      input.packageDigest,
      JSON.stringify(input.manifest),
      input.releaseNotes,
      input.storageKey
    ]
  )
  return asVersion(result.rows[0] as Row)
}

export async function insertUpload(
  tx: Queryable,
  input: {
    id: string
    accountId: string
    expectedSha256: string
    expectedBytes: number
    quarantineKey: string
    expiresAt: Date
  }
): Promise<SkillUploadRow> {
  const result = await tx.query(
    `INSERT INTO skill_package_uploads
       (id, account_id, expected_sha256, expected_bytes, quarantine_key, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING ${UPLOAD_COLUMNS}`,
    [
      input.id,
      input.accountId,
      input.expectedSha256,
      input.expectedBytes,
      input.quarantineKey,
      input.expiresAt
    ]
  )
  return asUpload(result.rows[0] as Row)
}

export async function findUpload(db: Queryable, id: string): Promise<SkillUploadRow | null> {
  const result = await db.query(
    `SELECT ${UPLOAD_COLUMNS} FROM skill_package_uploads WHERE id = $1`,
    [id]
  )
  const row = result.rows[0]
  return row === undefined ? null : asUpload(row)
}

export async function findOwnedUpload(
  db: Queryable,
  accountId: string,
  id: string,
  options: { lock?: boolean } = {}
): Promise<SkillUploadRow | null> {
  const result = await db.query(
    `SELECT ${UPLOAD_COLUMNS} FROM skill_package_uploads
      WHERE id = $1 AND account_id = $2
      ${options.lock === true ? 'FOR UPDATE' : ''}`,
    [id, accountId]
  )
  const row = result.rows[0]
  return row === undefined ? null : asUpload(row)
}

// Receipt is the only in-place update a pending upload accepts; the transition trigger refuses a
// second receipt and every transition out of a terminal state.
export async function claimUploadReceipt(
  tx: Queryable,
  input: { id: string; bytes: number; now: number }
): Promise<boolean> {
  const result = await tx.query(
    `UPDATE skill_package_uploads
        SET received_at = now(), received_bytes = $2
      WHERE id = $1 AND state = 'pending' AND received_at IS NULL
        AND expires_at > $3
      RETURNING id`,
    [input.id, input.bytes, new Date(input.now)]
  )
  return result.rows.length > 0
}

export async function listSharesForPackage(
  db: Queryable,
  packageId: string
): Promise<SkillShareRow[]> {
  const result = await db.query(
    `SELECT ${SHARE_COLUMNS} FROM skill_shares
      WHERE package_id = $1 AND revoked_at IS NULL
      ORDER BY created_at DESC, id DESC`,
    [packageId]
  )
  return result.rows.map(asShare)
}

export async function markUploadFinalized(tx: Queryable, id: string): Promise<void> {
  await tx.query(`UPDATE skill_package_uploads SET state = 'finalized' WHERE id = $1`, [id])
}

export async function markUploadFailed(
  tx: Queryable,
  input: { id: string; failureCode: string }
): Promise<void> {
  await tx.query(
    `UPDATE skill_package_uploads SET state = 'failed', failure_code = $2 WHERE id = $1 AND state = 'pending'`,
    [input.id, input.failureCode]
  )
}

// A competing POST that failed verification must never fail a row another request already received.
export async function markUploadFailedIfUnreceived(
  tx: Queryable,
  input: { id: string; failureCode: string }
): Promise<void> {
  await tx.query(
    `UPDATE skill_package_uploads SET state = 'failed', failure_code = $2
      WHERE id = $1 AND state = 'pending' AND received_at IS NULL`,
    [input.id, input.failureCode]
  )
}

export async function markUploadExpired(tx: Queryable, id: string): Promise<void> {
  await tx.query(
    `UPDATE skill_package_uploads SET state = 'expired' WHERE id = $1 AND state = 'pending'`,
    [id]
  )
}

export async function expireUploads(
  db: Queryable,
  now: Date = new Date()
): Promise<{ id: string; quarantineKey: string }[]> {
  const result = await db.query(
    `UPDATE skill_package_uploads
        SET state = 'expired'
      WHERE state = 'pending' AND expires_at <= $1
      RETURNING id, quarantine_key`,
    [now]
  )
  return result.rows.map((row) => ({
    id: asText(row.id),
    quarantineKey: asText(row.quarantine_key)
  }))
}

export async function listPendingUploadIds(db: Queryable): Promise<string[]> {
  const result = await db.query(
    `SELECT id FROM skill_package_uploads WHERE state = 'pending' AND expires_at > now()`
  )
  return result.rows.map((row) => asText(row.id))
}

export async function insertShare(
  tx: Queryable,
  input: { id: string; packageId: string; pinnedVersionId: string | null; url: string }
): Promise<SkillShareRow> {
  const result = await tx.query(
    `INSERT INTO skill_shares (id, package_id, pinned_version_id, url)
     VALUES ($1, $2, $3, $4)
     RETURNING ${SHARE_COLUMNS}`,
    [input.id, input.packageId, input.pinnedVersionId, input.url]
  )
  return asShare(result.rows[0] as Row)
}

export async function findShare(db: Queryable, id: string): Promise<SkillShareRow | null> {
  const result = await db.query(`SELECT ${SHARE_COLUMNS} FROM skill_shares WHERE id = $1`, [id])
  const row = result.rows[0]
  return row === undefined ? null : asShare(row)
}

// Anonymous resolution: a share is readable only while live and its package is not tombstoned.
export async function findLiveShare(
  db: Queryable,
  id: string
): Promise<{ share: SkillShareRow; packageName: string; packageDescription: string } | null> {
  const result = await db.query(
    `SELECT s.id, s.package_id, s.pinned_version_id, s.created_at, s.revoked_at, s.url,
            p.name AS package_name, p.description AS package_description
       FROM skill_shares s
       JOIN skill_packages p ON p.id = s.package_id
      WHERE s.id = $1 AND s.revoked_at IS NULL AND p.deleted_at IS NULL`,
    [id]
  )
  const row = result.rows[0]
  if (row === undefined) {
    return null
  }
  return {
    share: asShare(row),
    packageName: asText(row.package_name),
    packageDescription: asText(row.package_description)
  }
}

export async function listSharesForAccount(
  db: Queryable,
  accountId: string
): Promise<{ share: SkillShareRow; packageName: string; packageDescription: string }[]> {
  const result = await db.query(
    `SELECT s.id, s.package_id, s.pinned_version_id, s.created_at, s.revoked_at, s.url,
            p.name AS package_name, p.description AS package_description
       FROM skill_shares s
       JOIN skill_packages p ON p.id = s.package_id
      WHERE p.account_id = $1 AND p.deleted_at IS NULL AND s.revoked_at IS NULL
      ORDER BY s.created_at DESC, s.id DESC`,
    [accountId]
  )
  return result.rows.map((row) => ({
    share: asShare(row),
    packageName: asText(row.package_name),
    packageDescription: asText(row.package_description)
  }))
}

export async function revokeShare(
  tx: Queryable,
  input: { accountId: string; shareId: string }
): Promise<boolean> {
  const result = await tx.query(
    `UPDATE skill_shares s
        SET revoked_at = now()
       FROM skill_packages p
      WHERE s.id = $2 AND p.id = s.package_id
        AND p.account_id = $1 AND p.deleted_at IS NULL
        AND s.revoked_at IS NULL
      RETURNING s.id`,
    [input.accountId, input.shareId]
  )
  return result.rows.length > 0
}

export async function revokeSharesForPackage(tx: Queryable, packageId: string): Promise<number> {
  const result = await tx.query(
    `UPDATE skill_shares SET revoked_at = now()
      WHERE package_id = $1 AND revoked_at IS NULL`,
    [packageId]
  )
  return result.rowCount ?? 0
}

export async function tombstonePackage(
  tx: Queryable,
  input: { accountId: string; packageId: string }
): Promise<boolean> {
  const result = await tx.query(
    `UPDATE skill_packages SET deleted_at = clock_timestamp()
      WHERE id = $1 AND account_id = $2 AND deleted_at IS NULL
      RETURNING id`,
    [input.packageId, input.accountId]
  )
  return result.rows.length > 0
}

// The reservation a row holds is its own expected_bytes. Settling excludes that row explicitly, so
// a row that expires mid-finalize cannot make the query double-count or under-count it.
export async function quotaUsage(
  db: Queryable,
  accountId: string,
  options: { excludeUploadId?: string } = {}
): Promise<{
  packages: number
  versionBytes: number
  pendingUploads: number
  pendingBytes: number
}> {
  const exclude = options.excludeUploadId ?? null
  const result = await db.query(
    `SELECT
       (SELECT count(*)::int FROM skill_packages p
         WHERE p.account_id = $1 AND p.deleted_at IS NULL) AS packages,
       (SELECT coalesce(sum(v.compressed_bytes), 0)::bigint
          FROM skill_package_versions v
          JOIN skill_packages p ON p.id = v.package_id
         WHERE p.account_id = $1 AND p.deleted_at IS NULL) AS version_bytes,
       (SELECT count(*)::int FROM skill_package_uploads u
         WHERE u.account_id = $1 AND u.state = 'pending' AND u.expires_at > now()
           AND ($2::uuid IS NULL OR u.id <> $2::uuid)) AS pending_uploads,
       (SELECT coalesce(sum(u.expected_bytes), 0)::bigint FROM skill_package_uploads u
         WHERE u.account_id = $1 AND u.state = 'pending' AND u.expires_at > now()
           AND ($2::uuid IS NULL OR u.id <> $2::uuid)) AS pending_bytes`,
    [accountId, exclude]
  )
  const row = result.rows[0] ?? {}
  return {
    packages: Number(row.packages ?? 0),
    versionBytes: Number(row.version_bytes ?? 0),
    pendingUploads: Number(row.pending_uploads ?? 0),
    pendingBytes: Number(row.pending_bytes ?? 0)
  }
}

// Serialises quota checks and package creation per account; false means the account is gone.
export async function lockAccount(tx: Queryable, accountId: string): Promise<boolean> {
  const result = await tx.query('SELECT id FROM accounts WHERE id = $1 FOR UPDATE', [accountId])
  return result.rows.length > 0
}

export type SkillIdempotencyRow = Readonly<{
  requestSha256: Buffer
  kind: string
  resourceId: string
}>

export async function findSkillIdempotency(
  db: Queryable,
  accountId: string,
  key: string
): Promise<SkillIdempotencyRow | null> {
  const result = await db.query(
    `SELECT request_sha256, kind, resource_id FROM skill_idempotency
      WHERE account_id = $1 AND key = $2`,
    [accountId, key]
  )
  const row = result.rows[0]
  if (row === undefined || !Buffer.isBuffer(row.request_sha256)) {
    return null
  }
  return {
    requestSha256: row.request_sha256,
    kind: asText(row.kind),
    resourceId: asText(row.resource_id)
  }
}

// False means another request already recorded this key; the caller re-reads it and replays.
export async function recordSkillIdempotency(
  tx: Queryable,
  input: {
    accountId: string
    key: string
    requestSha256: Buffer
    kind: 'upload' | 'finalize' | 'share'
    resourceId: string
  }
): Promise<boolean> {
  const result = await tx.query(
    `INSERT INTO skill_idempotency (account_id, key, request_sha256, kind, resource_id)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (account_id, key) DO NOTHING
     RETURNING resource_id`,
    [input.accountId, input.key, input.requestSha256, input.kind, input.resourceId]
  )
  return result.rows.length > 0
}

// Which blob keys live versions still need, and when the rest were last tombstoned.
export async function blobReferenceReport(
  db: Queryable
): Promise<{ keep: Set<string>; deletedAtByKey: Map<string, number | null> }> {
  const result = await db.query(
    `SELECT v.storage_key,
            bool_or(p.deleted_at IS NULL) AS live,
            max(p.deleted_at) AS deleted_at
       FROM skill_package_versions v
       JOIN skill_packages p ON p.id = v.package_id
      GROUP BY v.storage_key`
  )
  const keep = new Set<string>()
  const deletedAtByKey = new Map<string, number | null>()
  for (const row of result.rows) {
    const key = asText(row.storage_key)
    if (row.live === true) {
      keep.add(key)
      continue
    }
    const deletedAt = asNullableDate(row.deleted_at)
    deletedAtByKey.set(key, deletedAt === null ? null : deletedAt.getTime())
  }
  return { keep, deletedAtByKey }
}
