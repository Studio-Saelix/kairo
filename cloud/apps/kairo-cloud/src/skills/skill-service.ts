import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { open, rm } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { BearerError, verifyBearer } from '../auth/jwt.js'
import type { SigningKeys } from '../auth/signing-keys.js'
import type { Database, Queryable } from '../db/pool.js'
import { hostKey, requestHostKey } from '../host-routing.js'
import { clientIpFrom } from '../identity/client-ip.js'
import { insertAuditEvent } from '../identity/identity-store.js'
import { errorFields, type Logger } from '../logger.js'
import { HourlyRateLimiter, type RateLimitScope } from '../artifacts/artifact-limits.js'
import { SKILL_LIMITS, type SkillLimitOverrides, type SkillQuota } from './skill-limits.js'
import { SkillArchiveRefusal, inspectSkillArchive } from './skill-archive.js'
import { SkillManifestRefusal } from './skill-manifest.js'
import { redactSkillRequestPath } from './skill-request-path.js'
import {
  signSkillGrant,
  signSkillPolicy,
  verifySkillGrant,
  verifySkillPolicy,
  type SkillSigningSecrets
} from './skill-signing.js'
import {
  blobReferenceReport,
  claimUploadReceipt,
  expireUploads,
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
  lockOwnedPackage,
  lockPackageById,
  lockShare,
  markUploadExpired,
  markUploadFailed,
  markUploadFailedIfUnreceived,
  markUploadFinalized,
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
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
// The archive's bundle-name grammar: route 6 must accept every name finalize can store.
const BUNDLE_NAME = /^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/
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

class SkillIdempotencyRaced extends Error {
  override name = 'SkillIdempotencyRaced'
}

const UploadRequest = z
  .object({
    expectedArchiveSha256: z.string(),
    expectedCompressedBytes: z.number()
  })
  .strict()

const FinalizeRequest = z
  .object({ releaseNotes: z.string().max(SKILL_LIMITS.maxReleaseNotesChars) })
  .strict()

const ShareRequest = z.object({ pinnedVersionId: z.string().regex(ID).optional() }).strict()

const InstallTargetRequest = z
  .object({ installTarget: z.enum(['local', 'remote']).optional() })
  .strict()

const AnonymousGrantRequest = z
  .object({
    versionId: z.string().regex(ID).optional(),
    installTarget: z.enum(['local', 'remote']).optional()
  })
  .strict()

const JSON_BODY_BYTES = 64 * 1024

// A browser that opens a share link gets an explanation, never a capability-bearing page. The id in
// the URL is the only thing it sees; nothing is resolved and nothing is echoed.
const SHARE_LANDING_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>Kairo skill share</title></head><body>
<h1>Open this link in Kairo</h1>
<p>This link shares a Kairo skill package. Open it in Kairo to review and install the skill.</p>
</body></html>`

function sha256(value: string): Buffer {
  return createHash('sha256').update(value).digest()
}

function requestHash(parts: readonly unknown[]): Buffer {
  return sha256(JSON.stringify(parts))
}

function manifestSummary(manifest: unknown): { name: string; description: string } {
  const value = (manifest ?? {}) as { bundleName?: unknown; name?: unknown; description?: unknown }
  return {
    name:
      typeof value.bundleName === 'string'
        ? value.bundleName
        : typeof value.name === 'string'
          ? value.name
          : '',
    description: typeof value.description === 'string' ? value.description : ''
  }
}

export function shareLink(issuer: string, shareId: string): string {
  return `${issuer}${SKILL_SHARE_PATH}/${shareId}`
}

function constraintOf(error: unknown): string {
  return String((error as { constraint?: unknown }).constraint ?? '')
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

  const fail = (
    c: Context,
    status: number,
    code: string,
    extra?: Record<string, unknown>
  ): Response => {
    c.header('Cache-Control', 'no-store')
    return c.json({ code, ...extra }, status as 200)
  }

  const packageNotFound = (c: Context): Response => fail(c, 404, 'skill_package_not_found')
  const shareNotFound = (c: Context): Response => fail(c, 404, 'skill_share_not_found')

  const allow = (c: Context, key: string, limit: number, scope: RateLimitScope): void => {
    const decision = limiter.take(key, limit)
    if (!decision.allowed) {
      throw new SkillRateLimited(decision, scope)
    }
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
    createHash('sha256')
      .update(sourceSalt)
      .update(`${purpose}\0${clientIp(c)}`)
      .digest('base64url')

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
      if (caught instanceof BearerError) {
        throw new SkillHttpError(caught.status, caught.code)
      }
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
    if (!parsed.success) {
      throw new SkillHttpError(400, 'invalid_request')
    }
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
    if (value === undefined || !ID.test(value)) {
      throw new SkillHttpError(404, code)
    }
    return value
  }

  const requireUploadId = (c: Context): string => {
    const value = c.req.param('uploadId')
    // The column is a uuid; a wire id that cannot be one must not reach the query.
    if (value === undefined || !UUID.test(value)) {
      throw new SkillHttpError(404, 'skill_upload_not_found')
    }
    return value
  }

  // A refused upload releases its reservation immediately; its quarantine file is left for the
  // sweep, so a failed request can never delete a file another request owns.
  const failPending = async (id: string, code: string): Promise<void> => {
    await db
      .withTransaction((tx) => markUploadFailed(tx, { id, failureCode: code }))
      .catch(() => undefined)
  }

  // A policy post that failed verification only fails its own receipt: a row another request
  // already received stays untouched.
  const failUnreceived = async (id: string, code: string): Promise<void> => {
    await db
      .withTransaction((tx) => markUploadFailedIfUnreceived(tx, { id, failureCode: code }))
      .catch(() => undefined)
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

  const ownedPackage = async (
    c: Context,
    accountId: string,
    packageId: string
  ): Promise<SkillPackageRow> => {
    if (!ID.test(packageId)) {
      throw new SkillPackageMissing()
    }
    const row = await findOwnedLivePackage(db, accountId, packageId)
    if (row === null) {
      throw new SkillPackageMissing()
    }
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

  // HMAC signing is deterministic, so re-signing with the row's own expiry reproduces the exact
  // policy URL a replay already received: same URL, same expiry.
  const policyFor = (
    upload: {
      id: string
      accountId: string
      expectedSha256: string
      expectedBytes: number
    },
    expiresAt: number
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
      grant: {
        url: `${issuer}/v1/skill-grants/${token}`,
        expiresAt: new Date(expiresAt).toISOString()
      },
      version: versionWire(version)
    }
  }

  const resolveShareVersion = async (
    source: Queryable,
    share: SkillShareRow
  ): Promise<SkillVersionRow | null> => {
    if (share.pinnedVersionId !== null) {
      return findVersion(source, share.packageId, share.pinnedVersionId)
    }
    const versions = await listVersions(source, share.packageId)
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
    if (requestHostKey(c, trustedProxyHops) !== hostKey(issuer)) {
      return shareNotFound(c)
    }
    await next()
  })
  router.use('/v1/skill-shares', async (c, next) => {
    if (requestHostKey(c, trustedProxyHops) !== hostKey(issuer)) {
      return shareNotFound(c)
    }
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
    const raw = await json(c, UploadRequest)
    if (!SHA256.test(raw.expectedArchiveSha256)) {
      throw new SkillHttpError(400, 'invalid_request')
    }
    if (!Number.isSafeInteger(raw.expectedCompressedBytes) || raw.expectedCompressedBytes < 1) {
      throw new SkillHttpError(400, 'invalid_request')
    }
    if (raw.expectedCompressedBytes > limits.maxCompressedBytes) {
      throw new SkillHttpError(400, 'skill_package_compressed_size_limit')
    }
    const expected = {
      expectedArchiveSha256: raw.expectedArchiveSha256,
      expectedCompressedBytes: raw.expectedCompressedBytes
    }
    const hash = requestHash([
      'upload',
      expected.expectedArchiveSha256,
      expected.expectedCompressedBytes
    ])

    const replayMint = async (existing: {
      requestSha256: Buffer
      kind: string
      resourceId: string
    }): Promise<Response> => {
      if (!existing.requestSha256.equals(hash) || existing.kind !== 'upload') {
        throw new SkillHttpError(409, 'idempotency_conflict')
      }
      const outcome = await db.withTransaction(async (tx) => {
        if (!(await lockAccount(tx, accountId))) {
          return { kind: 'gone' as const }
        }
        const usage = await quotaUsage(tx, accountId)
        if (
          usage.packages + usage.pendingUploads > quota.maxPackagesPerAccount ||
          usage.versionBytes + usage.pendingBytes > quota.maxBytesPerAccount
        ) {
          return { kind: 'quota' as const }
        }
        const upload = await findOwnedUpload(tx, accountId, existing.resourceId, { lock: true })
        return upload === null ? { kind: 'conflict' as const } : { kind: 'replay' as const, upload }
      })
      if (outcome.kind === 'quota') {
        throw new SkillHttpError(413, 'skill_package_storage_quota_exceeded')
      }
      if (outcome.kind === 'gone') {
        throw new SkillHttpError(401, 'invalid_token')
      }
      if (outcome.kind === 'conflict') {
        throw new SkillHttpError(409, 'idempotency_conflict')
      }
      return c.json(
        {
          upload: {
            id: outcome.upload.id,
            policy: policyFor(outcome.upload, outcome.upload.expiresAt.getTime())
          }
        },
        201
      )
    }

    const existing = await findSkillIdempotency(db, accountId, key)
    if (existing !== null) {
      return replayMint(existing)
    }

    let outcome
    try {
      outcome = await db.withTransaction(async (tx) => {
        if (!(await lockAccount(tx, accountId))) {
          return { kind: 'gone' as const }
        }
        const usage = await quotaUsage(tx, accountId)
        if (usage.packages + usage.pendingUploads + 1 > quota.maxPackagesPerAccount) {
          return { kind: 'quota' as const }
        }
        if (
          usage.versionBytes + usage.pendingBytes + expected.expectedCompressedBytes >
          quota.maxBytesPerAccount
        ) {
          return { kind: 'quota' as const }
        }
        const id = randomUUID()
        const upload = await insertUpload(tx, {
          id,
          accountId,
          expectedSha256: expected.expectedArchiveSha256,
          expectedBytes: expected.expectedCompressedBytes,
          quarantineKey: `quarantine/${id}`,
          expiresAt: new Date(now() + limits.policyTtlMs)
        })
        if (
          !(await recordSkillIdempotency(tx, {
            accountId,
            key,
            requestSha256: hash,
            kind: 'upload',
            resourceId: id
          }))
        ) {
          throw new SkillIdempotencyRaced()
        }
        return { kind: 'created' as const, upload }
      })
    } catch (caught) {
      if (
        caught instanceof SkillIdempotencyRaced ||
        constraintOf(caught) === 'skill_idempotency_pkey'
      ) {
        const raced = await findSkillIdempotency(db, accountId, key)
        if (raced === null) {
          throw new SkillHttpError(409, 'idempotency_conflict')
        }
        return replayMint(raced)
      }
      throw caught
    }

    if (outcome.kind === 'quota') {
      throw new SkillHttpError(413, 'skill_package_storage_quota_exceeded')
    }
    if (outcome.kind === 'gone') {
      throw new SkillHttpError(401, 'invalid_token')
    }
    return c.json(
      {
        upload: {
          id: outcome.upload.id,
          policy: policyFor(outcome.upload, outcome.upload.expiresAt.getTime())
        }
      },
      201
    )
  })

  // 2. The signed policy post. It streams the archive, never buffering it.
  router.post('/v1/skill-packages/uploads/:uploadId/archive', async (c) => {
    const uploadId = requireUploadId(c)
    const policyToken = c.req.query('policy')
    const claims = verifySkillPolicy(secrets, policyToken, now())
    if (claims === null || claims.uploadId !== uploadId) {
      throw new SkillHttpError(403, 'skill_upload_policy_invalid')
    }
    const upload = await findUpload(db, uploadId)
    if (
      upload === null ||
      upload.accountId !== claims.accountId ||
      upload.expectedSha256 !== claims.expectedSha256 ||
      upload.expectedBytes !== claims.expectedBytes
    ) {
      throw new SkillHttpError(404, 'skill_upload_not_found')
    }
    if (upload.expiresAt.getTime() <= now()) {
      throw new SkillHttpError(404, 'skill_upload_not_found')
    }
    // A finalized upload's policy post is the same verified replay as an already-received one: the
    // client may be retrying after it lost the finalize response, so it must be able to reach
    // finalize again.
    if (upload.state === 'failed') {
      throw new SkillHttpError(409, upload.failureCode ?? 'skill_package_archive_invalid')
    }
    if (upload.state === 'expired') {
      throw new SkillHttpError(404, 'skill_upload_not_found')
    }
    // A second post of the same policy is a replay: the bytes are verified again and discarded, and
    // the stored quarantine is never rewritten or removed.
    const replaying = upload.receivedAt !== null

    const body = c.req.raw.body
    if (body === null) {
      throw new SkillHttpError(400, 'invalid_request')
    }
    const length = c.req.header('content-length')
    if (length !== undefined) {
      const announced = Number(length)
      if (
        !Number.isSafeInteger(announced) ||
        announced < 0 ||
        announced > claims.expectedBytes + limits.uploadEnvelopeBytes
      ) {
        if (!replaying) {
          await failUnreceived(upload.id, 'skill_package_compressed_size_limit')
        }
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
            if (written.bytesWritten <= 0) {
              throw new Error('skill upload write failed')
            }
            offset += written.bytesWritten
          }
        }
      })
      const keys = Object.keys(result.fields)
      if (keys.length !== 1 || keys[0] !== 'policy' || result.fields.policy !== policyToken) {
        throw new SkillHttpError(400, 'invalid_request')
      }
      bytes = result.bytes
      await handle.sync()
      const actual = hash.digest('hex')
      if (bytes !== claims.expectedBytes || actual !== claims.expectedSha256) {
        const code =
          bytes > limits.maxCompressedBytes
            ? 'skill_package_compressed_size_limit'
            : 'skill_package_upload_mismatch'
        if (!replaying) {
          await failUnreceived(upload.id, code)
        }
        throw new SkillHttpError(409, code)
      }
    } catch (caught) {
      await handle.close().catch(() => undefined)
      await rm(temp, { force: true }).catch(() => undefined)
      if (caught instanceof UploadBodyRefusal) {
        const code =
          caught.reason === 'file_too_large' || caught.reason === 'body_too_large'
            ? 'skill_package_compressed_size_limit'
            : 'invalid_request'
        if (!replaying) {
          await failUnreceived(upload.id, code)
        }
        throw new SkillHttpError(code === 'invalid_request' ? 400 : 413, code)
      }
      throw caught
    }
    await handle.close().catch(() => undefined)

    if (replaying) {
      await rm(temp, { force: true }).catch(() => undefined)
      return c.json({ upload: { id: upload.id, bytes: upload.receivedBytes ?? bytes } }, 200)
    }
    // Promotion happens before the receipt commits and is idempotent by content hash: a crash in
    // between leaves a retryable upload (the same bytes are found already promoted), never a
    // consumed receipt without bytes or an orphan quarantine file.
    try {
      await blobs.promoteQuarantine(upload.id, claims.expectedSha256, claims.expectedBytes, temp)
    } catch (caught) {
      await rm(temp, { force: true }).catch(() => undefined)
      logger.warn('skill quarantine promotion failed', errorFields(caught))
      throw new SkillHttpError(503, 'skill_upload_retry')
    }
    const claimed = await claimUploadReceipt(db, { id: upload.id, bytes, now: now() })
    if (!claimed) {
      const fresh = await findUpload(db, upload.id)
      if (fresh !== null && fresh.expiresAt.getTime() <= now()) {
        throw new SkillHttpError(404, 'skill_upload_not_found')
      }
      if (fresh?.receivedAt !== null && fresh?.state === 'pending') {
        return c.json({ upload: { id: upload.id, bytes: fresh.receivedBytes ?? bytes } }, 200)
      }
      if (fresh?.state === 'finalized') {
        return c.json({ upload: { id: upload.id, bytes: fresh.receivedBytes ?? bytes } }, 200)
      }
      throw new SkillHttpError(409, 'skill_upload_already_received')
    }
    return c.json({ upload: { id: upload.id, bytes } }, 200)
  })

  // 3. Finalize: recompute everything from the quarantined bytes, then promote and commit. The
  // upload's state is only decided inside the transaction that commits the version.
  router.post('/v1/skill-packages/uploads/:uploadId/finalize', smallBody, async (c) => {
    const accountId = await accountOf(c)
    allow(c, `skill:write:${accountId}`, limits.writeLimitPerHour, 'account')
    const key = idempotencyKey(c)
    const uploadId = requireUploadId(c)
    const body = await json(c, FinalizeRequest)
    const hash = requestHash(['finalize', uploadId, body.releaseNotes])

    const replayFinalize = async (existing: {
      requestSha256: Buffer
      kind: string
      resourceId: string
    }): Promise<Response> => {
      if (!existing.requestSha256.equals(hash) || existing.kind !== 'finalize') {
        throw new SkillHttpError(409, 'idempotency_conflict')
      }
      const version = await findVersionById(db, existing.resourceId)
      if (version === null) {
        throw new SkillHttpError(409, 'idempotency_conflict')
      }
      return c.json({ version: versionWire(version) }, 201)
    }

    const existing = await findSkillIdempotency(db, accountId, key)
    if (existing !== null) {
      return replayFinalize(existing)
    }

    const upload = await findOwnedUpload(db, accountId, uploadId)
    if (upload === null) {
      throw new SkillHttpError(404, 'skill_upload_not_found')
    }
    if (upload.expiresAt.getTime() <= now()) {
      throw new SkillHttpError(404, 'skill_upload_not_found')
    }
    // Terminal states never revert (the transition trigger enforces it) and an unreceived row
    // cannot have bytes, so these early refusals are stable. The transaction re-checks anyway.
    if (upload.state === 'finalized') {
      throw new SkillHttpError(409, 'skill_upload_not_pending')
    }
    if (upload.state === 'failed') {
      throw new SkillHttpError(409, upload.failureCode ?? 'skill_package_archive_invalid')
    }
    if (upload.state === 'expired') {
      throw new SkillHttpError(404, 'skill_upload_not_found')
    }
    if (upload.receivedAt === null) {
      throw new SkillHttpError(409, 'skill_upload_incomplete')
    }

    const stream = await blobs.openQuarantine(upload.id, upload.expectedSha256)
    if (stream === null) {
      // A peer with the same key may have finalized and promoted the file already; replay it
      // before reporting a failure.
      const raced = await findSkillIdempotency(db, accountId, key)
      if (
        raced !== null &&
        raced.requestSha256.equals(hash) &&
        raced.kind === 'finalize' &&
        (await findVersionById(db, raced.resourceId)) !== null
      ) {
        return replayFinalize(raced)
      }
      const fresh = await findUpload(db, upload.id)
      if (fresh?.state === 'finalized') {
        throw new SkillHttpError(409, 'skill_upload_not_pending')
      }
      await failPending(upload.id, 'skill_package_upload_mismatch')
      throw new SkillHttpError(409, 'skill_package_upload_mismatch')
    }
    let summary
    try {
      summary = await inspectSkillArchive(stream)
    } catch (caught) {
      const refusal = failureCodeOf(caught)
      await failPending(upload.id, refusal.code)
      throw new SkillHttpError(refusal.status, refusal.code, { reason: refusal.reason })
    }
    if (
      summary.archiveSha256 !== upload.expectedSha256 ||
      summary.compressedBytes !== upload.expectedBytes
    ) {
      await failPending(upload.id, 'skill_package_upload_mismatch')
      throw new SkillHttpError(409, 'skill_package_upload_mismatch')
    }
    const storageKey = skillStorageKey(summary.archiveSha256)

    let outcome
    try {
      outcome = await db.withTransaction(async (tx) => {
        if (!(await lockAccount(tx, accountId))) {
          return { kind: 'gone' as const }
        }
        const locked = await findOwnedUpload(tx, accountId, uploadId, { lock: true })
        if (locked === null) {
          return { kind: 'missing' as const }
        }
        if (locked.state !== 'pending') {
          return { kind: 'not_pending' as const }
        }
        if (locked.receivedAt === null) {
          return { kind: 'incomplete' as const }
        }
        if (locked.expiresAt.getTime() <= now()) {
          await markUploadExpired(tx, uploadId)
          return { kind: 'expired' as const }
        }

        // The quota query excludes this upload's own reservation, so settling is exact even when
        // the row has just passed its expiry.
        const usage = await quotaUsage(tx, accountId, { excludeUploadId: uploadId })
        const live = await findLivePackageByName(tx, accountId, summary.name, { lock: true })
        let pkg: SkillPackageRow | null = live
        // A terminal refusal releases this upload's reservation in the same transaction, so a
        // competing finalize sees the released quota immediately.
        const refuse = async <K extends RefusalKind>(kind: K): Promise<{ kind: K }> => {
          await markUploadFailed(tx, { id: uploadId, failureCode: failureCodeFor(kind) })
          return { kind }
        }
        if (pkg !== null) {
          // An existing name with a different id means this archive belongs to another package.
          if (pkg.id !== summary.packageId) {
            return refuse('name_taken')
          }
        } else {
          const other = await findPackageById(tx, summary.packageId)
          // A tombstoned id is never reused, and another account's id is never adopted.
          if (other !== null) {
            return refuse('id_conflict')
          }
          if (usage.packages >= quota.maxPackagesPerAccount) {
            return refuse('quota')
          }
        }
        if (
          usage.versionBytes + usage.pendingBytes + summary.compressedBytes >
          quota.maxBytesPerAccount
        ) {
          return refuse('quota')
        }
        // Every refusal that needs the package id is decided before the first write, so a refusal
        // can never commit an empty live package.
        if (pkg !== null) {
          const duplicate = await findVersionByArchive(tx, pkg.id, summary.archiveSha256)
          if (duplicate !== null) {
            await markUploadFinalized(tx, uploadId)
            if (
              !(await recordSkillIdempotency(tx, {
                accountId,
                key,
                requestSha256: hash,
                kind: 'finalize',
                resourceId: duplicate.id
              }))
            ) {
              throw new SkillIdempotencyRaced()
            }
            return { kind: 'duplicate' as const, version: duplicate }
          }
        }
        if ((await findVersionById(tx, summary.versionId)) !== null) {
          return refuse('version_conflict')
        }
        if (pkg === null) {
          pkg = await insertPackage(tx, {
            id: summary.packageId,
            accountId,
            name: summary.name,
            description: summary.description
          })
        }
        // Serialize promotion with the sweeper's re-check-and-unlink for the same key.
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [storageKey])
        await blobs.promote(uploadId, summary.archiveSha256)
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
        await markUploadFinalized(tx, uploadId)
        if (
          !(await recordSkillIdempotency(tx, {
            accountId,
            key,
            requestSha256: hash,
            kind: 'finalize',
            resourceId: version.id
          }))
        ) {
          throw new SkillIdempotencyRaced()
        }
        return { kind: 'created' as const, version }
      })
    } catch (caught) {
      if (
        caught instanceof SkillIdempotencyRaced ||
        constraintOf(caught) === 'skill_idempotency_pkey'
      ) {
        const raced = await findSkillIdempotency(db, accountId, key)
        if (raced === null) {
          throw new SkillHttpError(409, 'idempotency_conflict')
        }
        return replayFinalize(raced)
      }
      const constraint = constraintOf(caught)
      if (constraint === 'skill_package_versions_package_id_archive_sha256_key') {
        const duplicate = await findVersionByArchive(db, summary.packageId, summary.archiveSha256)
        if (duplicate !== null) {
          return c.json({ version: versionWire(duplicate) }, 201)
        }
        throw new SkillHttpError(409, 'skill_package_version_conflict')
      }
      if (constraint === 'skill_package_versions_pkey') {
        throw new SkillHttpError(409, 'skill_package_version_conflict')
      }
      if (constraint === 'skill_packages_pkey' || constraint === 'skill_packages_live_name_key') {
        await failPending(upload.id, 'skill_package_id_conflict')
        throw new SkillHttpError(409, 'skill_package_id_conflict')
      }
      // Anything else is infrastructure or a crash: the transaction rolled back and the quarantine
      // copy is still in place, so leave the upload pending and let the client retry.
      throw caught
    }

    if (outcome.kind === 'gone') {
      throw new SkillHttpError(401, 'invalid_token')
    }
    if (outcome.kind === 'missing') {
      throw new SkillHttpError(404, 'skill_upload_not_found')
    }
    if (outcome.kind === 'not_pending') {
      // A concurrent finalize with this key may have recorded the replay we need.
      const raced = await findSkillIdempotency(db, accountId, key)
      if (raced !== null && raced.requestSha256.equals(hash) && raced.kind === 'finalize') {
        return replayFinalize(raced)
      }
      throw new SkillHttpError(409, 'skill_upload_not_pending')
    }
    if (outcome.kind === 'expired') {
      throw new SkillHttpError(404, 'skill_upload_not_found')
    }
    if (outcome.kind === 'incomplete') {
      throw new SkillHttpError(409, 'skill_upload_incomplete')
    }
    if (outcome.kind === 'name_taken') {
      throw new SkillHttpError(409, 'skill_package_name_taken')
    }
    if (outcome.kind === 'id_conflict') {
      throw new SkillHttpError(409, 'skill_package_id_conflict')
    }
    if (outcome.kind === 'version_conflict') {
      throw new SkillHttpError(409, 'skill_package_version_conflict')
    }
    if (outcome.kind === 'quota') {
      throw new SkillHttpError(413, 'skill_package_storage_quota_exceeded')
    }
    await blobs
      .removeQuarantine(uploadId)
      .catch((caught: unknown) => logger.warn('skill quarantine not removed', errorFields(caught)))
    await audit({
      accountId,
      kind:
        outcome.kind === 'duplicate' ? 'skill_package_version_reused' : 'skill_package_published',
      detail: { packageId: outcome.version.packageId, versionId: outcome.version.id }
    })
    return c.json({ version: versionWire(outcome.version) }, 201)
  })

  // 4. Create a share. The package row is locked so a concurrent package delete (which takes it
  // for update, revokes every share and tombstones) cannot interleave: either we insert first and
  // the delete revokes us, or the delete commits first and this is a 404.
  router.post('/v1/skill-packages/:packageId/shares', smallBody, async (c) => {
    const accountId = await accountOf(c)
    allow(c, `skill:write:${accountId}`, limits.writeLimitPerHour, 'account')
    const key = idempotencyKey(c)
    const packageId = requireId(c, 'packageId')
    const body = await json(c, ShareRequest)
    const hash = requestHash(['share', packageId, body.pinnedVersionId ?? null])

    const replayShare = async (existing: {
      requestSha256: Buffer
      kind: string
      resourceId: string
    }): Promise<Response> => {
      if (!existing.requestSha256.equals(hash) || existing.kind !== 'share') {
        throw new SkillHttpError(409, 'idempotency_conflict')
      }
      const share = await findShare(db, existing.resourceId)
      if (share === null) {
        throw new SkillHttpError(409, 'idempotency_conflict')
      }
      return c.json({ share: { id: share.id, url: share.url } }, 201)
    }

    const existing = await findSkillIdempotency(db, accountId, key)
    if (existing !== null) {
      return replayShare(existing)
    }

    let outcome
    try {
      outcome = await db.withTransaction(async (tx) => {
        // Lock order everywhere: account, then package, then share.
        if (!(await lockAccount(tx, accountId))) {
          return { kind: 'missing' as const }
        }
        const pkg = await lockOwnedPackage(tx, accountId, packageId, 'update')
        if (pkg === null) {
          return { kind: 'missing' as const }
        }
        if (
          body.pinnedVersionId !== undefined &&
          (await findVersion(tx, pkg.id, body.pinnedVersionId)) === null
        ) {
          return { kind: 'pin_missing' as const }
        }
        const id = randomBytes(24).toString('base64url')
        const share = await insertShare(tx, {
          id,
          packageId: pkg.id,
          pinnedVersionId: body.pinnedVersionId ?? null,
          url: shareLink(issuer, id)
        })
        if (
          !(await recordSkillIdempotency(tx, {
            accountId,
            key,
            requestSha256: hash,
            kind: 'share',
            resourceId: share.id
          }))
        ) {
          throw new SkillIdempotencyRaced()
        }
        return { kind: 'created' as const, share }
      })
    } catch (caught) {
      if (
        caught instanceof SkillIdempotencyRaced ||
        constraintOf(caught) === 'skill_idempotency_pkey'
      ) {
        const raced = await findSkillIdempotency(db, accountId, key)
        if (raced === null) {
          throw new SkillHttpError(409, 'idempotency_conflict')
        }
        return replayShare(raced)
      }
      throw caught
    }

    if (outcome.kind === 'missing') {
      return packageNotFound(c)
    }
    if (outcome.kind === 'pin_missing') {
      throw new SkillHttpError(404, 'skill_version_not_found')
    }
    await audit({ accountId, kind: 'skill_share_created', detail: { packageId } })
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
    if (name === undefined || !BUNDLE_NAME.test(name)) {
      throw new SkillHttpError(400, 'invalid_request')
    }
    const pkg = await findLivePackageByName(db, accountId, name)
    if (pkg === null) {
      return fail(c, 404, 'skill_package_name_free')
    }
    c.header('Cache-Control', 'no-store')
    return c.json({ package: { id: pkg.id } })
  })

  // 7. Owner download grant. The package row is held for share, so a concurrent delete or share
  // revocation either commits first (404) or waits until the grant is minted.
  router.post(
    '/v1/skill-packages/:packageId/versions/:versionId/download-grants',
    smallBody,
    async (c) => {
      const accountId = await accountOf(c)
      allow(c, `skill:read:${accountId}`, limits.readLimitPerHour, 'account')
      await json(c, InstallTargetRequest)
      const packageId = requireId(c, 'packageId')
      const versionId = requireId(c, 'versionId', 'skill_version_not_found')
      const outcome = await db.withTransaction(async (tx) => {
        // Lock order everywhere: account, then package. The grant is signed before this commits,
        // while the package row is still share-locked, so a delete that commits first can never be
        // followed by a signature.
        if (!(await lockAccount(tx, accountId))) {
          return { kind: 'gone' as const }
        }
        const pkg = await lockOwnedPackage(tx, accountId, packageId, 'share')
        if (pkg === null) {
          return { kind: 'missing' as const }
        }
        const version = await findVersion(tx, pkg.id, versionId)
        if (version === null) {
          return { kind: 'version' as const }
        }
        return { kind: 'ok' as const, body: grantResponse(version) }
      })
      if (outcome.kind === 'gone') {
        throw new SkillHttpError(401, 'invalid_token')
      }
      if (outcome.kind === 'missing') {
        return packageNotFound(c)
      }
      if (outcome.kind === 'version') {
        throw new SkillHttpError(404, 'skill_version_not_found')
      }
      c.header('Cache-Control', 'no-store')
      return c.json(outcome.body, 201)
    }
  )

  // 8. Anonymous share resolution: identical 404 for missing, revoked, deleted and expired.
  router.get('/v1/skill-shares/:shareId', async (c) => {
    allow(c, anonymousKey(c, 'share-read'), limits.shareReadsPerHour, 'network')
    const shareId = c.req.param('shareId')
    if (shareId === undefined || !ID.test(shareId)) {
      return shareNotFound(c)
    }
    const found = await findLiveShare(db, shareId)
    if (found === null) {
      return shareNotFound(c)
    }
    const version = await resolveShareVersion(db, found.share)
    if (version === null) {
      return shareNotFound(c)
    }
    c.header('Cache-Control', 'no-store')
    return c.json({ share: { id: found.share.id, version: versionWire(version) } })
  })

  // 9. Anonymous grant. The current target is resolved under shared locks on the share and package
  // row; a stale version id is a coded 409, never a grant for arbitrary bytes.
  router.post('/v1/skill-shares/:shareId/download-grants', smallBody, async (c) => {
    allow(c, anonymousKey(c, 'share-grant'), limits.grantMintsPerHour, 'network')
    const shareId = c.req.param('shareId')
    if (shareId === undefined || !ID.test(shareId)) {
      return shareNotFound(c)
    }
    const body = await json(c, AnonymousGrantRequest)
    const outcome = await db.withTransaction(async (tx) => {
      // The share is read without a lock only to learn its package, then the locks are taken in
      // the one order used everywhere: package, then share. Revalidating under the locks makes the
      // unlocked read harmless, and package delete (package, then shares) cannot deadlock with it.
      const seed = await findShare(tx, shareId)
      if (seed === null) {
        return { kind: 'missing' as const }
      }
      const pkg = await lockPackageById(tx, seed.packageId, 'share')
      if (pkg === null || pkg.deletedAt !== null) {
        return { kind: 'missing' as const }
      }
      const share = await lockShare(tx, shareId)
      if (share === null || share.revokedAt !== null || share.packageId !== pkg.id) {
        return { kind: 'missing' as const }
      }
      const current = await resolveShareVersion(tx, share)
      if (current === null) {
        return { kind: 'missing' as const }
      }
      if (body.versionId !== undefined && body.versionId !== current.id) {
        return { kind: 'moved' as const }
      }
      // Signed before the transaction commits, while the share and package rows are still locked.
      return { kind: 'ok' as const, body: grantResponse(current) }
    })
    if (outcome.kind === 'missing') {
      return shareNotFound(c)
    }
    if (outcome.kind === 'moved') {
      throw new SkillHttpError(409, 'skill_grant_target_moved')
    }
    c.header('Cache-Control', 'no-store')
    return c.json(outcome.body, 201)
  })

  // 10. Every live owned share, newest first. Revoked rows are kept but never listed: the client's
  // owned-share type has no revoked field, so listing one would render a dead link as live.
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
    if (shareId === undefined || !ID.test(shareId)) {
      return shareNotFound(c)
    }
    const revoked = await revokeShare(db, { accountId, shareId })
    if (!revoked) {
      return shareNotFound(c)
    }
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
      // Account, then package, then shares: the same order every other route uses.
      if (!(await lockAccount(tx, accountId))) {
        return false
      }
      const pkg = await lockOwnedPackage(tx, accountId, packageId, 'update')
      if (pkg === null) {
        return false
      }
      await revokeSharesForPackage(tx, pkg.id)
      // clock_timestamp() is evaluated after the package lock is granted, so the retention window
      // starts after any grant that committed just before this delete, not at transaction start.
      return tombstonePackage(tx, { accountId, packageId: pkg.id })
    })
    if (!removed) {
      return packageNotFound(c)
    }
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
    if (claims === null) {
      return fail(c, 404, 'skill_grant_not_found')
    }
    const version = await findVersionById(db, claims.versionId)
    if (
      version === null ||
      version.storageKey !== claims.storageKey ||
      version.archiveSha256 !== claims.generation
    ) {
      return fail(c, 404, 'skill_grant_not_found')
    }
    const blob = await blobs.openBlob(version.storageKey)
    if (blob === null) {
      return fail(c, 404, 'skill_grant_not_found')
    }
    c.header('Content-Type', 'application/vnd.orca.skill+tar+gzip')
    c.header('Content-Disposition', 'attachment; filename="package.tar.gz"')
    c.header('X-Content-Type-Options', 'nosniff')
    c.header('Cache-Control', 'no-store')
    c.header('Content-Length', String(blob.size))
    return c.body(Readable.toWeb(blob.stream) as ReadableStream)
  })

  // A share link opened in a browser explains itself; it never resolves or echoes the capability.
  router.get('/skills/share/:shareId', (c) => {
    c.header('Cache-Control', 'no-store')
    c.header('Content-Type', 'text/html; charset=utf-8')
    c.header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'")
    c.header('X-Content-Type-Options', 'nosniff')
    return c.body(SHARE_LANDING_HTML, 200)
  })

  // The feature is on, so an unmatched skill path still answers with a code: a bare 404 would be a
  // support ticket for the client.
  router.all('/v1/skill-packages', (c) => packageNotFound(c))
  router.all('/v1/skill-packages/*', (c) => packageNotFound(c))
  router.all('/v1/skill-shares', (c) => shareNotFound(c))
  router.all('/v1/skill-shares/*', (c) => shareNotFound(c))
  router.all('/v1/skill-grants/*', (c) => fail(c, 404, 'skill_grant_not_found'))
  router.all('/skills/share/*', (c) => shareNotFound(c))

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
    if (caught instanceof SkillPackageMissing) {
      return packageNotFound(c)
    }
    if (caught instanceof SkillHttpError) {
      return fail(c, caught.status, caught.code, caught.extra)
    }
    if (caught instanceof BearerError) {
      return fail(c, caught.status, caught.code)
    }
    if (caught instanceof z.ZodError) {
      return fail(c, 400, 'invalid_request')
    }
    // A capability segment must never reach the log, not even on an unexpected error.
    logger.error('skill request failed', {
      path: redactSkillRequestPath(c.req.path),
      ...errorFields(caught)
    })
    return fail(c, 500, 'internal')
  })

  return router
}

class SkillPackageMissing extends Error {
  override name = 'SkillPackageMissing'
}

type RefusalKind = 'name_taken' | 'id_conflict' | 'version_conflict' | 'quota'

function failureCodeFor(kind: RefusalKind): string {
  switch (kind) {
    case 'name_taken':
      return 'skill_package_name_taken'
    case 'id_conflict':
      return 'skill_package_id_conflict'
    case 'version_conflict':
      return 'skill_package_version_conflict'
    case 'quota':
      return 'skill_package_storage_quota_exceeded'
  }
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

/**
 * Upload expiry, quarantine cleanup and blob sweeping; safe to run on a timer and on delete.
 * The unlink runs inside a transaction that holds the same advisory lock a publish takes, and
 * re-checks for a live version after taking it, so a blob a concurrent publish just reused is
 * never removed.
 */
export async function sweepSkillStorage(
  db: Database,
  blobs: SkillBlobStore,
  nowMs: number = Date.now()
): Promise<{ uploads: number; quarantine: number; blobs: number }> {
  const expired = await expireUploads(db, new Date(nowMs))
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
    orphanCutoffMs: nowMs - SKILL_LIMITS.orphanGraceMs,
    gate: (key, remove) =>
      db.withTransaction(async (tx) => {
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [key])
        const live = await tx.query(
          `SELECT 1 FROM skill_package_versions v
             JOIN skill_packages p ON p.id = v.package_id
            WHERE v.storage_key = $1 AND p.deleted_at IS NULL
            LIMIT 1`,
          [key]
        )
        if (live.rows.length > 0) {
          return false
        }
        await remove()
        return true
      })
  })
  return { uploads: expired.length, quarantine, blobs: blobsRemoved }
}
