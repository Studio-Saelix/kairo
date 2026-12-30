import type { Queryable, Row } from '../db/pool.js'

export type ArtifactSourceContentType = 'text/html' | 'text/markdown'

export type ArtifactRow = Readonly<{
  id: string
  accountId: string
  slug: string
  title: string | null
  originalFileName: string | null
  sourceContentType: ArtifactSourceContentType
  byteSize: number
  currentVersion: number
  createdAt: Date
  // Postgres' own microsecond text, so a keyset cursor never truncates and skips a same-ms row.
  createdAtKey: string
  updatedAt: Date
  expiresAt: Date
  deletedAt: Date | null
}>

export const ARTIFACT_COLUMNS = `id, account_id, slug, title, original_file_name, source_content_type,
  byte_size, current_version, created_at, updated_at, expires_at, deleted_at,
  created_at::text AS created_at_key`

const asDate = (value: unknown): Date => new Date(String(value))

function asArtifact(row: Row): ArtifactRow {
  return {
    id: String(row.id),
    accountId: String(row.account_id),
    slug: String(row.slug),
    title: row.title === null || row.title === undefined ? null : String(row.title),
    originalFileName:
      row.original_file_name === null || row.original_file_name === undefined
        ? null
        : String(row.original_file_name),
    sourceContentType: String(row.source_content_type) as ArtifactSourceContentType,
    byteSize: Number(row.byte_size),
    currentVersion: Number(row.current_version),
    createdAt: asDate(row.created_at),
    createdAtKey: String(row.created_at_key),
    updatedAt: asDate(row.updated_at),
    expiresAt: asDate(row.expires_at),
    deletedAt:
      row.deleted_at === null || row.deleted_at === undefined ? null : asDate(row.deleted_at)
  }
}

export async function listArtifacts(
  db: Queryable,
  input: { accountId: string; limit: number; cursor?: { createdAtKey: string; id: string } }
): Promise<ArtifactRow[]> {
  const result = input.cursor
    ? await db.query(
        `SELECT ${ARTIFACT_COLUMNS} FROM artifacts
          WHERE account_id = $1 AND deleted_at IS NULL
            AND (created_at, id) < ($2::timestamptz, $3::uuid)
          ORDER BY created_at DESC, id DESC
          LIMIT $4`,
        [input.accountId, input.cursor.createdAtKey, input.cursor.id, input.limit]
      )
    : await db.query(
        `SELECT ${ARTIFACT_COLUMNS} FROM artifacts
          WHERE account_id = $1 AND deleted_at IS NULL
          ORDER BY created_at DESC, id DESC
          LIMIT $2`,
        [input.accountId, input.limit]
      )
  return result.rows.map(asArtifact)
}

export async function findArtifactBySlug(
  db: Queryable,
  slug: string,
  options: { lock?: boolean } = {}
): Promise<ArtifactRow | null> {
  const result = await db.query(
    `SELECT ${ARTIFACT_COLUMNS} FROM artifacts WHERE slug = $1${options.lock ? ' FOR UPDATE' : ''}`,
    [slug]
  )
  const row = result.rows[0]
  return row ? asArtifact(row) : null
}

export async function findArtifactById(db: Queryable, id: string): Promise<ArtifactRow | null> {
  const result = await db.query(`SELECT ${ARTIFACT_COLUMNS} FROM artifacts WHERE id = $1`, [id])
  const row = result.rows[0]
  return row ? asArtifact(row) : null
}

export async function accountUsage(
  db: Queryable,
  accountId: string
): Promise<{ artifacts: number; bytes: number }> {
  const result = await db.query(
    `SELECT count(*)::int AS artifacts, coalesce(sum(byte_size), 0)::bigint AS bytes
       FROM artifacts WHERE account_id = $1 AND deleted_at IS NULL`,
    [accountId]
  )
  return {
    artifacts: Number(result.rows[0]?.artifacts ?? 0),
    bytes: Number(result.rows[0]?.bytes ?? 0)
  }
}

// Serialises quota checks and creates per account; a false result means the account is gone.
export async function lockAccount(tx: Queryable, accountId: string): Promise<boolean> {
  const result = await tx.query('SELECT id FROM accounts WHERE id = $1 FOR UPDATE', [accountId])
  return result.rows.length > 0
}

export async function insertArtifact(
  tx: Queryable,
  input: {
    accountId: string
    slug: string
    title: string | null
    originalFileName: string | null
    sourceContentType: ArtifactSourceContentType
    byteSize: number
    lifetimeMs: number
  }
): Promise<ArtifactRow> {
  const result = await tx.query(
    `INSERT INTO artifacts
       (account_id, slug, title, original_file_name, source_content_type, byte_size, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, now() + ($7::bigint) * interval '1 millisecond')
     RETURNING ${ARTIFACT_COLUMNS}`,
    [
      input.accountId,
      input.slug,
      input.title,
      input.originalFileName,
      input.sourceContentType,
      input.byteSize,
      input.lifetimeMs
    ]
  )
  return asArtifact(result.rows[0] as Row)
}

export async function bumpArtifactVersion(
  tx: Queryable,
  input: {
    id: string
    version: number
    title: string | null
    originalFileName: string | null
    sourceContentType: ArtifactSourceContentType
    byteSize: number
    lifetimeMs: number
  }
): Promise<ArtifactRow | null> {
  const result = await tx.query(
    `UPDATE artifacts
        SET current_version = $2,
            title = $3,
            original_file_name = $4,
            source_content_type = $5,
            byte_size = $6,
            updated_at = now(),
            expires_at = now() + ($7::bigint) * interval '1 millisecond'
      WHERE id = $1 AND deleted_at IS NULL
      RETURNING ${ARTIFACT_COLUMNS}`,
    [
      input.id,
      input.version,
      input.title,
      input.originalFileName,
      input.sourceContentType,
      input.byteSize,
      input.lifetimeMs
    ]
  )
  const row = result.rows[0]
  return row ? asArtifact(row) : null
}

export async function saveEditToken(
  tx: Queryable,
  artifactId: string,
  tokenHash: Buffer
): Promise<void> {
  await tx.query(
    `INSERT INTO artifact_edit_tokens (artifact_id, token_hash) VALUES ($1, $2)
     ON CONFLICT (artifact_id) DO UPDATE SET token_hash = EXCLUDED.token_hash`,
    [artifactId, tokenHash]
  )
}

export async function loadEditTokenHash(tx: Queryable, artifactId: string): Promise<Buffer | null> {
  const result = await tx.query(
    'SELECT token_hash FROM artifact_edit_tokens WHERE artifact_id = $1',
    [artifactId]
  )
  const value = result.rows[0]?.token_hash
  return Buffer.isBuffer(value) ? value : null
}

export async function findIdempotency(
  db: Queryable,
  accountId: string,
  key: string
): Promise<{ requestSha256: Buffer; artifactId: string } | null> {
  const result = await db.query(
    'SELECT request_sha256, artifact_id FROM artifact_idempotency WHERE account_id = $1 AND key = $2',
    [accountId, key]
  )
  const row = result.rows[0]
  if (!row || !Buffer.isBuffer(row.request_sha256)) {
    return null
  }
  return { requestSha256: row.request_sha256, artifactId: String(row.artifact_id) }
}

// False means another request already recorded this key: the caller re-reads it and replays.
export async function recordIdempotency(
  tx: Queryable,
  input: { accountId: string; key: string; requestSha256: Buffer; artifactId: string }
): Promise<boolean> {
  const result = await tx.query(
    `INSERT INTO artifact_idempotency (account_id, key, request_sha256, artifact_id)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (account_id, key) DO NOTHING
     RETURNING artifact_id`,
    [input.accountId, input.key, input.requestSha256, input.artifactId]
  )
  return result.rows.length > 0
}

// Soft delete: the row keeps the slug reserved so an expired link never shows a new document.
export async function markArtifactDeleted(
  db: Queryable,
  accountId: string,
  slug: string
): Promise<string | null> {
  const result = await db.query(
    `UPDATE artifacts SET deleted_at = now(), updated_at = now()
      WHERE account_id = $1 AND slug = $2 AND deleted_at IS NULL
      RETURNING id`,
    [accountId, slug]
  )
  const id = result.rows[0]?.id
  return id === undefined ? null : String(id)
}
