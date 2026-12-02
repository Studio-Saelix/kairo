import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { open, rm } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { BearerError, verifyBearer } from '../auth/jwt.js'
import type { SigningKeys } from '../auth/signing-keys.js'
import type { Database } from '../db/pool.js'
import { hostKey, requestHostKey } from '../host-routing.js'
import { clientIpFrom } from '../identity/client-ip.js'
import { insertAuditEvent } from '../identity/identity-store.js'
import { errorFields, type Logger } from '../logger.js'
import { HourlyRateLimiter, type RateLimitScope } from '../artifacts/artifact-limits.js'
import { SKILL_LIMITS, type SkillLimitOverrides, type SkillQuota } from './skill-limits.js'
import { SkillArchiveRefusal, inspectSkillArchive } from './skill-archive.js'
import { SkillManifestRefusal } from './skill-manifest.js'
import {
  signSkillGrant,
  signSkillPolicy,
  verifySkillGrant,
  verifySkillPolicy,
  type SkillSigningSecrets
} from './skill-signing.js'
import {
  blobReferenceReport,
  expireUploads,
  extendUploadExpiry,
  findLivePackageByName,
  findLiveShare,
  findOwnedLivePackage,
  findOwnedUpload,
  findPackageById,
  findShare,
  findSkillIdempotency,
  findUpload,
  findVersion,
  findVersionByArchive,
  findVersionById,
  insertPackage,
  insertShare,
  insertUpload,
  insertVersion,
  listPendingUploadIds,
  listSharesForAccount,
  listSharesForPackage,
  listVersions,
  lockAccount,
  markUploadFailed,
  markUploadFinalized,
  markUploadReceived as claimUploadReceived,
  quotaUsage,
  recordSkillIdempotency,
  revokeShare,
  revokeSharesForPackage,
  tombstonePackage,
  type SkillPackageRow,
  type SkillShareRow,
  type SkillVersionRow
} from './skill-store.js'
import { skillStorageKey, type SkillBlobStore } from './skill-storage.js'
import { UploadBodyRefusal, readUploadMultipart } from './skill-upload-body.js'

export const SKILL_SHARE_PATH = '/skills/share'

const ID = /^[A-Za-z0-9_-]{1,128}$/
const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/
const SHA256 = /^[a-f0-9]{64}$/
const IDEMPOTENCY_KEY = /^[\x21-\x7e]{1,255}$/

export type SkillServiceDeps = Readonly<{
  db: Database
  logger: Logger
  keys: SigningKeys
  /** Identity origin; policy and grant URLs must live on it. */
  issuer: string
  blobs: SkillBlobStore
  quota: SkillQuota
  /** HMAC keys for the policy and grant URLs, derived once at startup from the signing material. */
  secrets: SkillSigningSecrets
  now?: () => number
  trustedProxyHops?: number
  limits?: SkillLimitOverrides
}>

class SkillHttpError extends Error {
  override name = 'SkillHttpError'
  constructor(
    readonly status: number,
    readonly code: string,
    readonly extra?: Record<string, unknown>
  ) {
    super(code)
  }
}

class SkillRateLimited extends Error {
  override name = 'SkillRateLimited'
  constructor(
    readonly decision: Extract<ReturnType<HourlyRateLimiter['take']>, { allowed: false }>,
    readonly scope: RateLimitScope
  ) {
    super('skill_rate_limited')
  }
}

const UploadRequest = z
  .object({
    expectedArchiveSha256: z.string().regex(SHA256),
    expectedCompressedBytes: z.number().int().min(1).max(SKILL_LIMITS.maxCompressedBytes)
  })
  .strict()

const FinalizeRequest = z
  .object({ releaseNotes: z.string().max(SKILL_LIMITS.maxReleaseNotesChars) })
  .strict()

const ShareRequest = z
  .object({ pinnedVersionId: z.string().regex(ID).optional() })
  .strict()

const AnonymousGrantRequest = z
  .object({
    versionId: z.string().regex(ID).optional(),
    installTarget: z.enum(['local', 'remote']).optional()
  })
  .strict()

const JSON_BODY_BYTES = 64 * 1024

function sha256(value: string): Buffer {
  return createHash('sha256').update(value).digest()
}

function requestHash(parts: readonly unknown[]): Buffer {
  return sha256(JSON.stringify(parts))
}

function manifestSummary(manifest: unknown): { name: string; description: string } {
  const value = (manifest ?? {}) as { bundleName?: unknown; name?: unknown; description?: unknown }
  return {
    name: typeof value.bundleName === 'string' ? value.bundleName : typeof value.name === 'string' ? value.name : '',
    description: typeof value.description === 'string' ? value.description : ''
  }
}

export function shareLink(issuer: string, shareId: string): string {
  return `${issuer}${SKILL_SHARE_PATH}/${shareId}`
}

export function createSkillRoutes(deps: SkillServiceDeps): Hono {
  const { db, logger, keys, issuer, blobs } = deps
  const now = deps.now ?? (() => Date.now())
  const limits = { ...SKILL_LIMITS, ...deps.limits }
  const quota = deps.quota
  const trustedProxyHops = deps.trustedProxyHops ?? 0
  const secrets = deps.secrets
  const limiter = new HourlyRateLimiter({ windowMs: limits.windowMs, now })
  // Anonymous throttling keys never contain a raw address: a per-process salt is enough because the
  // map is memory-only and a restart only forgives an unfinished window.
  const sourceSalt = randomBytes(16)
  const router = new Hono()

  const fail = (c: Context, status: number, code: string, extra?: Record<string, unknown>): Response => {
    c.header('Cache-Control', 'no-store')
    return c.json({ code, ...extra }, status as 200)
  }

  const packageNotFound = (c: Context): Response => fail(c, 404, 'skill_package_not_found')
  const shareNotFound = (c: Context): Response => fail(c, 404, 'skill_share_not_found')

  const allow = (c: Context, key: string, limit: number, scope: RateLimitScope): void => {
    const decision = limiter.take(key, limit)
    if (!decision.allowed) throw new SkillRateLimited(decision, scope)
  }

  const clientIp = (c: Context): string => {
    const incoming = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)
      ?.incoming
    return (
      clientIpFrom(
        c.req.header('x-forwarded-for'),
        incoming?.socket?.remoteAddress,
        trustedProxyHops
      ) ?? 'unknown'
    )
  }

  const anonymousKey = (c: Context, purpose: string): string =>
    createHash('sha256').update(sourceSalt).update(`${purpose}\0${clientIp(c)}`).digest('base64url')

  const accountOf = async (c: Context): Promise<string> => {
    try {
      const identity = await verifyBearer(
        db,
        keys,
        c.req.header('authorization'),
        'session',
        issuer,
        now()
      )
      return identity.sub
    } catch (caught) {
      if (caught instanceof BearerError) throw new SkillHttpError(caught.status, caught.code)
      throw caught
    }
  }

  const json = async <T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> => {
    let value: unknown
    try {
      value = await c.req.json()
    } catch {
      throw new SkillHttpError(400, 'invalid_request')
    }
    const parsed = schema.safeParse(value)
    if (!parsed.success) throw new SkillHttpError(400, 'invalid_request')
    return parsed.data
  }

  const idempotencyKey = (c: Context): string => {
    const key = c.req.header('idempotency-key')
    if (key === undefined || !IDEMPOTENCY_KEY.test(key)) {
      throw new SkillHttpError(400, 'idempotency_key_required')
    }
    return key
  }

  const requireId = (c: Context, name: string, code = 'skill_package_not_found'): string => {
    const value = c.req.param(name)
    if (value === undefined || !ID.test(value)) throw new SkillHttpError(404, code)
    return value
  }

  // A refused upload releases its quota reservation and its quarantine file immediately.
  const failUpload = async (id: string, code: string): Promise<void> => {
    await db
      .withTransaction((tx) => markUploadFailed(tx, { id, failureCode: code }))
      .catch(() => undefined)
    await blobs.removeQuarantine(id).catch(() => undefined)
  }

  const audit = async (input: {
    accountId: string | null
    kind: string
    detail: Record<string, unknown>
  }): Promise<void> => {
    try {
      await insertAuditEvent(db, input)
    } catch (caught) {
      logger.warn('skill audit write failed', { kind: input.kind, ...errorFields(caught) })
    }
  }

  const ownedPackage = async (c: Context, accountId: string, packageId: string): Promise<SkillPackageRow> => {
    if (!ID.test(packageId)) throw new SkillPackageMissing()
    const row = await findOwnedLivePackage(db, accountId, packageId)
    if (row === null) throw new SkillPackageMissing()
    return row
  }

  const versionWire = (row: SkillVersionRow) => {
    const summary = manifestSummary(row.manifest)
    return {
      packageId: row.packageId,
      versionId: row.id,
      name: summary.name,
      description: summary.description,
      packageDigest: row.packageDigest,
      archiveSha256: row.archiveSha256,
      compressedBytes: row.compressedBytes,
      createdAt: row.createdAt.toISOString(),
      releaseNotes: row.releaseNotes,
      manifest: row.manifest
    }
  }

  const shareWire = (share: SkillShareRow) => ({
    id: share.id,
    url: share.url,
    pinnedVersionId: share.pinnedVersionId ?? undefined,
    createdAt: share.createdAt.toISOString()
  })

  const policyFor = (
    upload: {
      id: string
      accountId: string
      expectedSha256: string
      expectedBytes: number
    },
    expiresAt: number = now() + limits.policyTtlMs
  ) => {
    const token = signSkillPolicy(secrets, {
      uploadId: upload.id,
      accountId: upload.accountId,
      expectedSha256: upload.expectedSha256,
      expectedBytes: upload.expectedBytes,
      expiresAt
    })
    return {
      url: `${issuer}/v1/skill-packages/uploads/${upload.id}/archive?policy=${encodeURIComponent(token)}`,
      fields: { policy: token } as Record<string, string>,
      expiresAt: new Date(expiresAt).toISOString()
    }
  }

  const grantResponse = (version: SkillVersionRow) => {
    const expiresAt = now() + limits.grantTtlMs
    const token = signSkillGrant(secrets, {
      versionId: version.id,
      storageKey: version.storageKey,
      generation: version.archiveSha256,
      expiresAt
    })
    return {
      grant: { url: `${issuer}/v1/skill-grants/${token}`, expiresAt: new Date(expiresAt).toISOString() },
      version: versionWire(version)
    }
  }

  const resolveShareVersion = async (
    share: SkillShareRow
  ): Promise<SkillVersionRow | null> => {
    if (share.pinnedVersionId !== null) {
      return findVersion(db, share.packageId, share.pinnedVersionId)
    }
    const versions = await listVersions(db, share.packageId)
    return versions[0] ?? null
  }

  // The policy post must answer on the identity origin, and no other host is a fallback.
  router.use('/v1/skill-packages', async (c, next) => {
    if (requestHostKey(c, trustedProxyHops) !== hostKey(issuer)) {
      return packageNotFound(c)
    }
    await next()
  })
  router.use('/v1/skill-packages/*', async (c, next) => {
    if (requestHostKey(c, trustedProxyHops) !== hostKey(issuer)) {
      return packageNotFound(c)
    }
    await next()
  })
  router.use('/v1/skill-shares/*', async (c, next) => {
    if (requestHostKey(c, trustedProxyHops) !== hostKey(issuer)) return shareNotFound(c)
    await next()
  })
  router.use('/v1/skill-shares', async (c, next) => {
    if (requestHostKey(c, trustedProxyHops) !== hostKey(issuer)) return shareNotFound(c)
    await next()
  })
  router.use('/v1/skill-grants/*', async (c, next) => {
    if (requestHostKey(c, trustedProxyHops) !== hostKey(issuer)) {
      return fail(c, 404, 'skill_grant_not_found')
    }
    await next()
  })

  const smallBody = bodyLimit({
    maxSize: JSON_BODY_BYTES,
    onError: (c) => fail(c, 413, 'invalid_request')
  })

  // 1. Mint the signed upload policy.
  router.post('/v1/skill-packages/uploads', smallBody, async (c) => {
    const accountId = await accountOf(c)
    allow(c, `skill:write:${accountId}`, limits.writeLimitPerHour, 'account')
    const key = idempotencyKey(c)
    const body = await json(c, UploadRequest)
    const hash = requestHash(['upload', body.expectedArchiveSha256, body.expectedCompressedBytes])
    const existing = await findSkillIdempotency(db, accountId, key)
    if (existing !== null) {
      if (!existing.requestSha256.equals(hash) || existing.kind !== 'upload') {
        throw new SkillHttpError(409, 'idempotency_conflict')
      }
      const replay = await findOwnedUpload(db, accountId, existing.resourceId)
      if (replay === null) throw new SkillHttpError(409, 'idempotency_conflict')
      // A replay re-signs a fresh policy, so the pending row's expiry moves with it.
      const expiresAt = now() + limits.policyTtlMs
      await db.withTransaction((tx) =>
        extendUploadExpiry(tx, { id: replay.id, expiresAt: new Date(expiresAt) })
      )
      return c.json({ upload: { id: replay.id, policy: policyFor(replay, expiresAt) } }, 201)
    }

    const outcome = await db.withTransaction(async (tx) => {
      if (!(await lockAccount(tx, accountId))) return { kind: 'gone' as const }
      const usage = await quotaUsage(tx, accountId)
      if (usage.packages + usage.pendingUploads + 1 > quota.maxPackagesPerAccount) {
        return { kind: 'quota' as const }
      }
      if (
        usage.versionBytes + usage.pendingBytes + body.expectedCompressedBytes >
        quota.maxBytesPerAccount
      ) {
        return { kind: 'quota' as const }
      }
      const id = randomUUID()
      const upload = await insertUpload(tx, {
        id,
        accountId,
        expectedSha256: body.expectedArchiveSha256,
        expectedBytes: body.expectedCompressedBytes,
        quarantineKey: `quarantine/${id}`,
        expiresAt: new Date(now() + limits.policyTtlMs)
      })
      const recorded = await recordSkillIdempotency(tx, {
        accountId,
        key,
        requestSha256: hash,
        kind: 'upload',
        resourceId: id
      })
      if (!recorded) return { kind: 'conflict' as const }
      return { kind: 'created' as const, upload }
    })

    if (outcome.kind === 'quota') throw new SkillHttpError(413, 'skill_package_storage_quota_exceeded')
    if (outcome.kind === 'gone') throw new SkillHttpError(401, 'invalid_token')
    if (outcome.kind === 'conflict') {
      const raced = await findSkillIdempotency(db, accountId, key)
      if (raced === null || !raced.requestSha256.equals(hash) || raced.kind !== 'upload') {
        throw new SkillHttpError(409, 'idempotency_conflict')
      }
      const upload = await findOwnedUpload(db, accountId, raced.resourceId)
      if (upload === null) throw new SkillHttpError(409, 'idempotency_conflict')
      const expiresAt = now() + limits.policyTtlMs
      await db.withTransaction((tx) =>
        extendUploadExpiry(tx, { id: upload.id, expiresAt: new Date(expiresAt) })
      )
      return c.json({ upload: { id: upload.id, policy: policyFor(upload, expiresAt) } }, 201)
    }
    return c.json({ upload: { id: outcome.upload.id, policy: policyFor(outcome.upload) } }, 201)
  })

  // 2. The signed policy post. It streams the archive, never buffering it.
  router.post('/v1/skill-packages/uploads/:uploadId/archive', async (c) => {
    const policyToken = c.req.query('policy')
    const claims = verifySkillPolicy(secrets, policyToken, now())
    if (claims === null || claims.uploadId !== c.req.param('uploadId')) {
      throw new SkillHttpError(403, 'skill_upload_policy_invalid')
    }
    const upload = await findUpload(db, claims.uploadId)
    if (
      upload === null ||
      upload.accountId !== claims.accountId ||
      upload.expectedSha256 !== claims.expectedSha256 ||
      upload.expectedBytes !== claims.expectedBytes
    ) {
      throw new SkillHttpError(404, 'skill_upload_not_found')
    }
    if (upload.expiresAt.getTime() <= now()) throw new SkillHttpError(404, 'skill_upload_not_found')
    if (upload.state !== 'pending') throw new SkillHttpError(409, 'skill_upload_not_pending')
    if (upload.receivedAt !== null) throw new SkillHttpError(409, 'skill_upload_already_received')

    const body = c.req.raw.body
    if (body === null) throw new SkillHttpError(400, 'invalid_request')
    const length = c.req.header('content-length')
    if (length !== undefined) {
      const announced = Number(length)
      if (!Number.isSafeInteger(announced) || announced < 0 || announced > claims.expectedBytes + limits.uploadEnvelopeBytes) {
        await failUpload(upload.id, 'skill_package_compressed_size_limit')
        throw new SkillHttpError(413, 'skill_package_compressed_size_limit')
      }
    }
    await blobs.prepare()
    const temp = blobs.quarantineTempPath(upload.id)
    const handle = await open(temp, 'w', 0o600)
    const hash = createHash('sha256')
    let bytes = 0
    try {
      const result = await readUploadMultipart({
        body: Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]),
        contentType: c.req.header('content-type'),
        maxBytes: claims.expectedBytes + limits.uploadEnvelopeBytes,
        maxFileBytes: claims.expectedBytes,
        write: async (chunk) => {
          hash.update(chunk)
          bytes += chunk.length
          let offset = 0
          while (offset < chunk.length) {
            const written = await handle.write(chunk, offset, chunk.length - offset)
            if (written.bytesWritten <= 0) throw new Error('skill upload write failed')
            offset += written.bytesWritten
          }
        }
      })
      // The signed field, when present, must be the token the URL was signed with.
      if (result.fields.policy !== undefined && result.fields.policy !== policyToken) {
        throw new SkillHttpError(403, 'skill_upload_policy_invalid')
      }
      bytes = result.bytes
      await handle.sync()
      const actual = hash.digest('hex')
      if (bytes !== claims.expectedBytes || actual !== claims.expectedSha256) {
        const code =
          bytes > limits.maxCompressedBytes
            ? 'skill_package_compressed_size_limit'
            : 'skill_package_upload_mismatch'
        await failUpload(upload.id, code)
        throw new SkillHttpError(409, code)
      }
    } catch (caught) {
      await handle.close().catch(() => undefined)
      await removeFile(temp)
      await blobs.removeQuarantine(upload.id).catch(() => undefined)
      if (caught instanceof UploadBodyRefusal) {
        const code =
          caught.reason === 'file_too_large' || caught.reason === 'body_too_large'
            ? 'skill_package_compressed_size_limit'
            : 'invalid_request'
        await failUpload(upload.id, code)
        throw new SkillHttpError(code === 'invalid_request' ? 400 : 413, code)
      }
      throw caught
    }
    await handle.close().catch(() => undefined)

    const claimed = await claimUploadReceived(db, { id: upload.id, bytes })
    if (!claimed) {
      await removeFile(temp)
      throw new SkillHttpError(409, 'skill_upload_already_received')
    }
    try {
      await blobs.commitQuarantine(upload.id, temp)
    } catch (caught) {
      await removeFile(temp)
      await failUpload(upload.id, 'skill_package_upload_mismatch')
      throw caught
    }
    return c.json({ upload: { id: upload.id, bytes } }, 200)
  })

  // 3. Finalize: recompute everything from the quarantined bytes, then promote and commit.
  router.post('/v1/skill-packages/uploads/:uploadId/finalize', smallBody, async (c) => {
    const accountId = await accountOf(c)
    allow(c, `skill:write:${accountId}`, limits.writeLimitPerHour, 'account')
    const key = idempotencyKey(c)
    const uploadId = c.req.param('uploadId')
    if (uploadId === undefined || !ID.test(uploadId)) throw new SkillHttpError(404, 'skill_upload_not_found')
    const body = await json(c, FinalizeRequest)
    const hash = requestHash(['finalize', uploadId, body.releaseNotes])
    const existing = await findSkillIdempotency(db, accountId, key)
    if (existing !== null) {
      if (!existing.requestSha256.equals(hash) || existing.kind !== 'finalize') {
        throw new SkillHttpError(409, 'idempotency_conflict')
      }
      const version = await findVersionById(db, existing.resourceId)
      if (version === null) throw new SkillHttpError(409, 'idempotency_conflict')
      return c.json({ version: versionWire(version) }, 201)
    }

    const upload = await findOwnedUpload(db, accountId, uploadId)
    if (upload === null || upload.state === 'expired' || upload.expiresAt.getTime() <= now()) {
      throw new SkillHttpError(404, 'skill_upload_not_found')
    }
    if (upload.state === 'finalized') throw new SkillHttpError(409, 'skill_upload_not_pending')
    if (upload.state === 'failed') {
      throw new SkillHttpError(409, upload.failureCode ?? 'skill_package_archive_invalid')
    }
    if (upload.receivedAt === null) throw new SkillHttpError(409, 'skill_upload_incomplete')

    const stream = await blobs.openQuarantine(upload.id)
    if (stream === null) {
      await failUpload(upload.id, 'skill_package_upload_mismatch')
      throw new SkillHttpError(409, 'skill_package_upload_mismatch')
    }
    let summary
    try {
      summary = await inspectSkillArchive(stream)
    } catch (caught) {
      const refusal = failureCodeOf(caught)
      await failUpload(upload.id, refusal.code)
      throw new SkillHttpError(refusal.status, refusal.code, { reason: refusal.reason })
    }
    if (
      summary.archiveSha256 !== upload.expectedSha256 ||
      summary.compressedBytes !== upload.expectedBytes
    ) {
      await failUpload(upload.id, 'skill_package_upload_mismatch')
      throw new SkillHttpError(409, 'skill_package_upload_mismatch')
    }

    let outcome
    try {
      outcome = await db.withTransaction(async (tx) => {
        if (!(await lockAccount(tx, accountId))) return { kind: 'gone' as const }
        const usage = await quotaUsage(tx, accountId)
        const live = await findLivePackageByName(tx, accountId, summary.name, { lock: true })
        let pkg: SkillPackageRow
        if (live !== null) {
          // An existing name with a different id means this archive belongs to another package.
          if (live.id !== summary.packageId) return { kind: 'name_taken' as const }
          pkg = live
        } else {
          const other = await findPackageById(tx, summary.packageId)
          // A tombstoned id is never reused, and another account's id is never adopted.
          if (other !== null) return { kind: 'id_conflict' as const }
          if (usage.packages >= quota.maxPackagesPerAccount) return { kind: 'quota' as const }
          pkg = await insertPackage(tx, {
            id: summary.packageId,
            accountId,
            name: summary.name,
            description: summary.description
          })
        }
        const settledBytes =
          usage.versionBytes + usage.pendingBytes - upload.expectedBytes + summary.compressedBytes
        if (settledBytes > quota.maxBytesPerAccount) return { kind: 'quota' as const }

        const duplicate = await findVersionByArchive(tx, pkg.id, summary.archiveSha256)
        if (duplicate !== null) {
          await markUploadFinalized(tx, upload.id)
          await recordSkillIdempotency(tx, {
            accountId,
            key,
            requestSha256: hash,
            kind: 'finalize',
            resourceId: duplicate.id
          })
          return { kind: 'duplicate' as const, version: duplicate }
        }
        if ((await findVersionById(tx, summary.versionId)) !== null) {
          return { kind: 'version_conflict' as const }
        }
        // Promote first: the row is only committed once the bytes sit at the content-addressed key.
        const storageKey = await blobs.promote(upload.id, summary.archiveSha256)
        const version = await insertVersion(tx, {
          id: summary.versionId,
          packageId: pkg.id,
          archiveSha256: summary.archiveSha256,
          compressedBytes: summary.compressedBytes,
          packageDigest: summary.digest,
          manifest: summary.manifest,
          releaseNotes: body.releaseNotes,
          storageKey
        })
        await markUploadFinalized(tx, upload.id)
        const recorded = await recordSkillIdempotency(tx, {
          accountId,
          key,
          requestSha256: hash,
          kind: 'finalize',
          resourceId: version.id
        })
        if (!recorded) throw new SkillIdempotencyRaced()
        return { kind: 'created' as const, version }
      })
    } catch (caught) {
      const constraint = String((caught as { constraint?: unknown }).constraint ?? '')
      if (caught instanceof SkillIdempotencyRaced || constraint === 'skill_idempotency_pkey') {
        const raced = await findSkillIdempotency(db, accountId, key)
        const replayed = raced === null ? null : await findVersionById(db, raced.resourceId)
        if (replayed === null) throw new SkillHttpError(409, 'idempotency_conflict')
        return c.json({ version: versionWire(replayed) }, 201)
      }
      // No version row is committed, so the reservation can be released immediately.
      await failUpload(upload.id, 'skill_package_archive_invalid')
      if (constraint === 'skill_packages_live_name_key') {
        throw new SkillHttpError(409, 'skill_package_name_taken')
      }
      if (constraint === 'skill_package_versions_package_id_archive_sha256_key') {
        const existingVersion = await findVersionByArchive(db, summary.packageId, summary.archiveSha256)
        if (existingVersion !== null) return c.json({ version: versionWire(existingVersion) }, 201)
        throw new SkillHttpError(409, 'skill_package_version_conflict')
      }
      if (constraint === 'skill_package_versions_pkey') {
        throw new SkillHttpError(409, 'skill_package_version_conflict')
      }
      throw caught
    }

    if (outcome.kind === 'gone') throw new SkillHttpError(401, 'invalid_token')
    if (outcome.kind === 'name_taken') {
      await failUpload(upload.id, 'skill_package_name_taken')
      throw new SkillHttpError(409, 'skill_package_name_taken')
    }
    if (outcome.kind === 'id_conflict') {
      await failUpload(upload.id, 'skill_package_id_conflict')
      throw new SkillHttpError(409, 'skill_package_id_conflict')
    }
    if (outcome.kind === 'version_conflict') {
      await failUpload(upload.id, 'skill_package_version_conflict')
      throw new SkillHttpError(409, 'skill_package_version_conflict')
    }
    if (outcome.kind === 'quota') {
      await failUpload(upload.id, 'skill_package_storage_quota_exceeded')
      throw new SkillHttpError(413, 'skill_package_storage_quota_exceeded')
    }
    if (outcome.kind === 'duplicate') {
      // The bytes are already stored under this digest; this upload's copy is not needed.
      await blobs.removeQuarantine(upload.id).catch(() => undefined)
    }
    await audit({
      accountId,
      kind: outcome.kind === 'duplicate' ? 'skill_package_version_reused' : 'skill_package_published',
      detail: { packageId: outcome.version.packageId, versionId: outcome.version.id }
    })
    return c.json({ version: versionWire(outcome.version) }, 201)
  })

  // 4. Create a share (the share id is the capability).
  router.post('/v1/skill-packages/:packageId/shares', smallBody, async (c) => {
    const accountId = await accountOf(c)
    allow(c, `skill:write:${accountId}`, limits.writeLimitPerHour, 'account')
    const key = idempotencyKey(c)
    const packageId = requireId(c, 'packageId')
    const body = await json(c, ShareRequest)
    const pkg = await ownedPackage(c, accountId, packageId)
    if (body.pinnedVersionId !== undefined) {
      if ((await findVersion(db, pkg.id, body.pinnedVersionId)) === null) {
        throw new SkillHttpError(409, 'skill_share_pinned_version_not_found')
      }
    }
    const hash = requestHash(['share', pkg.id, body.pinnedVersionId ?? null])
    const existing = await findSkillIdempotency(db, accountId, key)
    if (existing !== null) {
      if (!existing.requestSha256.equals(hash) || existing.kind !== 'share') {
        throw new SkillHttpError(409, 'idempotency_conflict')
      }
      const share = await findShare(db, existing.resourceId)
      if (share === null) throw new SkillHttpError(409, 'idempotency_conflict')
      return c.json({ share: { id: share.id, url: share.url } }, 201)
    }

    const outcome = await db.withTransaction(async (tx) => {
      const id = randomBytes(24).toString('base64url')
      const share = await insertShare(tx, {
        id,
        packageId: pkg.id,
        pinnedVersionId: body.pinnedVersionId ?? null,
        url: shareLink(issuer, id)
      })
      const recorded = await recordSkillIdempotency(tx, {
        accountId,
        key,
        requestSha256: hash,
        kind: 'share',
        resourceId: share.id
      })
      if (!recorded) return { kind: 'conflict' as const }
      return { kind: 'created' as const, share }
    })

    if (outcome.kind === 'conflict') {
      const raced = await findSkillIdempotency(db, accountId, key)
      if (raced === null || !raced.requestSha256.equals(hash) || raced.kind !== 'share') {
        throw new SkillHttpError(409, 'idempotency_conflict')
      }
      const share = await findShare(db, raced.resourceId)
      if (share === null) throw new SkillHttpError(409, 'idempotency_conflict')
      return c.json({ share: { id: share.id, url: share.url } }, 201)
    }
    await audit({ accountId, kind: 'skill_share_created', detail: { packageId: pkg.id } })
    return c.json({ share: { id: outcome.share.id, url: outcome.share.url } }, 201)
  })

  // 5. Owner view of one package.
  router.get('/v1/skill-packages/:packageId', async (c) => {
    const accountId = await accountOf(c)
    allow(c, `skill:read:${accountId}`, limits.readLimitPerHour, 'account')
    const pkg = await ownedPackage(c, accountId, requireId(c, 'packageId'))
    const versions = await listVersions(db, pkg.id)
    const shares = await listSharesForPackage(db, pkg.id)
    c.header('Cache-Control', 'no-store')
    return c.json({
      package: {
        id: pkg.id,
        name: pkg.name,
        description: pkg.description,
        createdAt: pkg.createdAt.toISOString(),
        canManage: true,
        versions: versions.map(versionWire),
        management: { shares: shares.map(shareWire) }
      }
    })
  })

  // 6. Name lookup: 404 means the name is free for this account, and it always carries a code.
  router.get('/v1/skill-packages/by-name/:name', async (c) => {
    const accountId = await accountOf(c)
    allow(c, `skill:read:${accountId}`, limits.readLimitPerHour, 'account')
    const name = c.req.param('name')
    if (name === undefined || !SKILL_NAME.test(name)) throw new SkillHttpError(400, 'invalid_request')
    const pkg = await findLivePackageByName(db, accountId, name)
    if (pkg === null) return fail(c, 404, 'skill_package_name_free')
    c.header('Cache-Control', 'no-store')
    return c.json({ package: { id: pkg.id } })
  })

  // 7. Owner download grant.
  router.post('/v1/skill-packages/:packageId/versions/:versionId/download-grants', smallBody, async (c) => {
    const accountId = await accountOf(c)
    allow(c, `skill:read:${accountId}`, limits.readLimitPerHour, 'account')
    const pkg = await ownedPackage(c, accountId, requireId(c, 'packageId'))
    const versionId = requireId(c, 'versionId', 'skill_version_not_found')
    const version = await findVersion(db, pkg.id, versionId)
    if (version === null) throw new SkillHttpError(404, 'skill_version_not_found')
    c.header('Cache-Control', 'no-store')
    return c.json(grantResponse(version), 201)
  })

  // 8. Anonymous share resolution: identical 404 for missing, revoked, deleted and expired.
  router.get('/v1/skill-shares/:shareId', async (c) => {
    allow(c, anonymousKey(c, 'share-read'), limits.shareReadsPerHour, 'network')
    const shareId = c.req.param('shareId')
    if (shareId === undefined || !ID.test(shareId)) return shareNotFound(c)
    const found = await findLiveShare(db, shareId)
    if (found === null) return shareNotFound(c)
    const version = await resolveShareVersion(found.share)
    if (version === null) return shareNotFound(c)
    c.header('Cache-Control', 'no-store')
    return c.json({ share: { id: found.share.id, version: versionWire(version) } })
  })

  // 9. Anonymous download grant for a live share.
  router.post('/v1/skill-shares/:shareId/download-grants', smallBody, async (c) => {
    allow(c, anonymousKey(c, 'share-grant'), limits.grantMintsPerHour, 'network')
    const shareId = c.req.param('shareId')
    if (shareId === undefined || !ID.test(shareId)) return shareNotFound(c)
    const found = await findLiveShare(db, shareId)
    if (found === null) return shareNotFound(c)
    const body = await json(c, AnonymousGrantRequest)
    let version: SkillVersionRow | null
    if (body.versionId !== undefined) {
      version = await findVersion(db, found.share.packageId, body.versionId)
      // The client re-previews on a moved target instead of installing different bytes.
      if (version === null) throw new SkillHttpError(409, 'skill_grant_target_moved')
    } else {
      version = await resolveShareVersion(found.share)
      if (version === null) return shareNotFound(c)
    }
    c.header('Cache-Control', 'no-store')
    return c.json(grantResponse(version), 201)
  })

  // 10. Every owned live share, newest first.
  router.get('/v1/skill-shares', async (c) => {
    const accountId = await accountOf(c)
    allow(c, `skill:read:${accountId}`, limits.readLimitPerHour, 'account')
    const rows = await listSharesForAccount(db, accountId)
    c.header('Cache-Control', 'no-store')
    return c.json({
      shares: rows.map((row) => ({
        id: row.share.id,
        url: row.share.url,
        packageId: row.share.packageId,
        name: row.packageName,
        description: row.packageDescription,
        createdAt: row.share.createdAt.toISOString()
      }))
    })
  })

  // 11. Revoke (never erase) a share.
  router.delete('/v1/skill-shares/:shareId', async (c) => {
    const accountId = await accountOf(c)
    allow(c, `skill:write:${accountId}`, limits.writeLimitPerHour, 'account')
    const shareId = c.req.param('shareId')
    if (shareId === undefined || !ID.test(shareId)) return shareNotFound(c)
    const revoked = await revokeShare(db, { accountId, shareId })
    if (!revoked) return shareNotFound(c)
    await audit({ accountId, kind: 'skill_share_revoked', detail: {} })
    c.header('Cache-Control', 'no-store')
    return c.body(null, 204)
  })

  // 12. Tombstone a package: revoke its shares, release quota, then sweep unreferenced blobs.
  router.delete('/v1/skill-packages/:packageId', async (c) => {
    const accountId = await accountOf(c)
    allow(c, `skill:write:${accountId}`, limits.writeLimitPerHour, 'account')
    const packageId = requireId(c, 'packageId')
    const removed = await db.withTransaction(async (tx) => {
      const pkg = await findOwnedLivePackage(tx, accountId, packageId, { lock: true })
      if (pkg === null) return false
      await revokeSharesForPackage(tx, pkg.id)
      return tombstonePackage(tx, { accountId, packageId: pkg.id })
    })
    if (!removed) return packageNotFound(c)
    await audit({ accountId, kind: 'skill_package_deleted', detail: { packageId } })
    await sweepSkillStorage(db, blobs, now()).catch((caught: unknown) =>
      logger.warn('skill blob sweep failed', errorFields(caught))
    )
    c.header('Cache-Control', 'no-store')
    return c.body(null, 204)
  })

  // 13. Signed single-object GET. Bytes are frozen by the digest in the grant.
  router.get('/v1/skill-grants/:token', async (c) => {
    allow(c, anonymousKey(c, 'grant-get'), limits.grantMintsPerHour, 'network')
    const claims = verifySkillGrant(secrets, c.req.param('token'), now())
    if (claims === null) return fail(c, 404, 'skill_grant_not_found')
    const version = await findVersionById(db, claims.versionId)
    if (
      version === null ||
      version.storageKey !== claims.storageKey ||
      version.archiveSha256 !== claims.generation
    ) {
      return fail(c, 404, 'skill_grant_not_found')
    }
    const blob = await blobs.openBlob(version.storageKey)
    if (blob === null) return fail(c, 404, 'skill_grant_not_found')
    c.header('Content-Type', 'application/vnd.orca.skill+tar+gzip')
    c.header('Content-Disposition', 'attachment; filename="package.tar.gz"')
    c.header('X-Content-Type-Options', 'nosniff')
    c.header('Cache-Control', 'no-store')
    c.header('Content-Length', String(blob.size))
    return c.body(Readable.toWeb(blob.stream) as ReadableStream)
  })

  router.onError((caught, c) => {
    if (caught instanceof SkillRateLimited) {
      const { decision } = caught
      c.header('Retry-After', String(decision.retryAfterSeconds))
      return fail(c, 429, 'skill_rate_limited', {
        retryAfterSeconds: decision.retryAfterSeconds,
        resetAt: decision.resetAt,
        scope: caught.scope,
        limit: decision.limit,
        windowSeconds: decision.windowSeconds,
        message: 'Too many skill requests. Try again later.'
      })
    }
    if (caught instanceof SkillPackageMissing) return packageNotFound(c)
    if (caught instanceof SkillHttpError) return fail(c, caught.status, caught.code, caught.extra)
    if (caught instanceof BearerError) return fail(c, caught.status, caught.code)
    if (caught instanceof z.ZodError) return fail(c, 400, 'invalid_request')
    logger.error('skill request failed', { path: c.req.path, ...errorFields(caught) })
    return fail(c, 500, 'internal')
  })

  return router
}

class SkillPackageMissing extends Error {
  override name = 'SkillPackageMissing'
}

class SkillIdempotencyRaced extends Error {
  override name = 'SkillIdempotencyRaced'
}


async function removeFile(path: string): Promise<void> {
  await rm(path, { force: true }).catch(() => undefined)
}

export function failureCodeOf(error: unknown): { status: number; code: string; reason: string } {
  const reason =
    error instanceof SkillArchiveRefusal || error instanceof SkillManifestRefusal
      ? error.reason
      : 'archive_unreadable'
  switch (reason) {
    case 'compressed_size_limit':
      return { status: 413, code: 'skill_package_compressed_size_limit', reason }
    case 'expanded_size_limit':
      return { status: 413, code: 'skill_package_expanded_size_limit', reason }
    case 'payload_limit':
      return { status: 413, code: 'skill_package_total_size_limit', reason }
    case 'file_size_limit':
      return { status: 413, code: 'skill_package_file_size_limit', reason }
    case 'file_count_limit':
      return { status: 413, code: 'skill_package_file_count_limit', reason }
    case 'manifest_size_limit':
      return { status: 413, code: 'skill_package_manifest_size_limit', reason }
    default:
      return { status: 400, code: 'skill_package_archive_invalid', reason }
  }
}

/** Upload expiry, quarantine cleanup and blob sweeping; safe to run on a timer and on delete. */
export async function sweepSkillStorage(
  db: Database,
  blobs: SkillBlobStore,
  nowMs: number = Date.now()
): Promise<{ uploads: number; quarantine: number; blobs: number }> {
  const expired = await expireUploads(db, new Date(nowMs))
  for (const upload of expired) {
    await blobs.removeQuarantine(upload.id).catch(() => undefined)
  }
  const pending = await listPendingUploadIds(db)
  const quarantine = await blobs.sweepQuarantine(
    new Set(pending),
    nowMs - SKILL_LIMITS.orphanGraceMs
  )
  const report = await blobReferenceReport(db)
  const blobsRemoved = await blobs.sweepBlobs({
    keep: report.keep,
    deletedAtByKey: report.deletedAtByKey,
    cutoffMs: nowMs - SKILL_LIMITS.deletedBlobGraceMs,
    orphanCutoffMs: nowMs - SKILL_LIMITS.orphanGraceMs
  })
  return { uploads: expired.length, quarantine, blobs: blobsRemoved }
}
