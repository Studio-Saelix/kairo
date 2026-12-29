import { createHash } from 'node:crypto'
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
import type { ArtifactBlobStore } from './artifact-blob-store.js'
import { decodeArtifactCursor, encodeArtifactCursor } from './artifact-cursor.js'
import {
  artifactEditTokenHash,
  editTokenMatches,
  newArtifactEditToken
} from './artifact-edit-token.js'
import {
  ARTIFACT_LIMITS,
  HourlyRateLimiter,
  type ArtifactLimitOverrides,
  type RateLimitScope
} from './artifact-limits.js'
import { renderArtifactPage } from './artifact-render.js'
import { isArtifactSlug, newArtifactSlug } from './artifact-slug.js'
import {
  accountUsage,
  bumpArtifactVersion,
  findArtifactById,
  findArtifactBySlug,
  findIdempotency,
  insertArtifact,
  listArtifacts,
  loadEditTokenHash,
  lockAccount,
  markArtifactDeleted,
  recordIdempotency,
  saveEditToken,
  type ArtifactRow,
  type ArtifactSourceContentType
} from './artifact-store.js'

export const ARTIFACT_PAGE_SIZE = 50

// Sandbox keeps the page in an opaque origin (no cookie, storage, forms, popups or top navigation);
// the rest bounds egress so a rendered document cannot beacon the viewer. `frame-ancestors` is absent
// on purpose: the desktop preview loads the page in an Electron <webview> guest, which is a framed
// context and would be blocked by it. No iframe in the client embeds /a/*.
export const ARTIFACT_PAGE_CSP = [
  'sandbox allow-scripts',
  "default-src 'none'",
  'img-src data:',
  "style-src 'unsafe-inline'",
  "base-uri 'none'",
  "form-action 'none'",
  "connect-src 'none'"
].join('; ')

// oxlint-disable-next-line no-control-regex -- control characters are exactly what this content check rejects.
const CONTROL = /[\u0000-\u001f\u007f]/
const IDEMPOTENCY_KEY = /^[\x21-\x7e]{1,255}$/
const SLUG_CONSTRAINT = 'artifacts_slug_key'

export type ArtifactServiceDeps = Readonly<{
  db: Database
  logger: Logger
  keys: SigningKeys
  /** Identity origin: the artifact *API* stays there; only pages move to the public origin. */
  issuer: string
  /** Public artifacts origin: where /a/{slug} is served from, never the identity origin. */
  publicUrl: string
  blobs: ArtifactBlobStore
  now?: () => number
  trustedProxyHops?: number
  limits?: ArtifactLimitOverrides
}>

class ArtifactHttpError extends Error {
  override name = 'ArtifactHttpError'
  constructor(
    readonly status: number,
    readonly code: string,
    readonly extra?: Record<string, unknown>
  ) {
    super(code)
  }
}

const WriteBody = z.object({
  content: z.string().min(1),
  contentType: z.enum(['text/html', 'text/markdown']),
  fileName: z.string().min(1).max(512),
  title: z.string().max(512).optional()
})

type WriteBody = z.infer<typeof WriteBody>

const sha256 = (value: string | Buffer): Buffer => createHash('sha256').update(value).digest()

// The idempotency hash covers the document, not its JSON presentation, so a replay may reorder keys.
function writeBodyHash(body: WriteBody): Buffer {
  return sha256(JSON.stringify([body.contentType, body.content, body.fileName, body.title ?? null]))
}

function cleanText(value: string): string | null {
  const text = value.trim()
  return text.length === 0 ? null : text
}

function toWireArtifact(row: ArtifactRow) {
  return {
    version: 1,
    slug: row.slug,
    title: row.title,
    originalFileName: row.originalFileName,
    sourceContentType: row.sourceContentType,
    renderedContentType: 'text/html' as const,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    byteSize: row.byteSize,
    deletedAt: null
  }
}

function shareUrlFor(publicUrl: string, slug: string): string {
  return `${publicUrl}/a/${slug}`
}

export function createArtifactRoutes(deps: ArtifactServiceDeps): Hono {
  const { db, logger, keys, issuer, publicUrl, blobs } = deps
  const now = deps.now ?? (() => Date.now())
  const limits = { ...ARTIFACT_LIMITS, ...deps.limits }
  const trustedProxyHops = deps.trustedProxyHops ?? 0
  const identityHost = hostKey(issuer)
  const publicHost = hostKey(publicUrl)
  const limiter = new HourlyRateLimiter({ windowMs: limits.windowMs, now })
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

  const notFound = (c: Context): Response => fail(c, 404, 'artifact_not_found')

  const rateLimited = (
    c: Context,
    decision: Extract<ReturnType<HourlyRateLimiter['take']>, { allowed: false }>,
    scope: RateLimitScope
  ): Response => {
    c.header('Retry-After', String(decision.retryAfterSeconds))
    return fail(c, 429, 'artifact_rate_limited', {
      retryAfterSeconds: decision.retryAfterSeconds,
      resetAt: decision.resetAt,
      scope,
      limit: decision.limit,
      windowSeconds: decision.windowSeconds,
      message: 'Too many artifact requests. Try again later.'
    })
  }

  const allow = (c: Context, key: string, limit: number, scope: RateLimitScope): void => {
    const decision = limiter.take(key, limit)
    if (!decision.allowed) {
      throw new RateLimited(decision, scope)
    }
  }

  const readJson = async (c: Context): Promise<unknown> => {
    try {
      return await c.req.json()
    } catch {
      throw new ArtifactHttpError(400, 'invalid_request')
    }
  }

  const writeBody = async (c: Context): Promise<WriteBody> => {
    const parsed = WriteBody.safeParse(await readJson(c))
    if (!parsed.success) {
      throw new ArtifactHttpError(400, 'invalid_request')
    }
    const body = parsed.data
    for (const field of [body.fileName, body.title ?? '']) {
      if (CONTROL.test(field)) {
        throw new ArtifactHttpError(400, 'invalid_request')
      }
    }
    if (Buffer.byteLength(body.content, 'utf8') > limits.maxContentBytes) {
      throw new ArtifactHttpError(413, 'content_too_large')
    }
    return body
  }

  const audit = async (event: {
    accountId: string | null
    kind: string
    detail: Record<string, unknown>
  }): Promise<void> => {
    try {
      await insertAuditEvent(db, event)
    } catch (caught) {
      logger.warn('artifact audit write failed', { kind: event.kind, ...errorFields(caught) })
    }
  }

  const payloadTooLarge = (c: Context): Response => fail(c, 413, 'payload_too_large')

  // An announced oversized body is refused before it is read; the streaming cap covers chunked
  // requests and a missing or bogus Content-Length.
  const streamingLimit = bodyLimit({ maxSize: limits.maxRequestBytes, onError: payloadTooLarge })
  const limitedBody = async (c: Context, next: () => Promise<void>): Promise<Response | void> => {
    const header = c.req.header('content-length')
    if (header !== undefined) {
      const length = Number(header)
      if (!Number.isSafeInteger(length) || length < 0 || length > limits.maxRequestBytes) {
        return payloadTooLarge(c)
      }
    }
    return streamingLimit(c, next)
  }

  // Called by each account route: a signed-in Kairo Cloud session, never a connector token.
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
        throw new ArtifactHttpError(caught.status, caught.code)
      }
      throw caught
    }
  }

  // Artifact HTML must never run on the identity origin: the auth cookie is Path=/, so same-origin
  // uploader script could drive /v1/desktop/auth/*. An unrecognised or absent host is a miss.
  const pageHostOnly = async (c: Context, next: () => Promise<void>): Promise<Response | void> => {
    if (requestHostKey(c, trustedProxyHops) !== publicHost) {
      return notFound(c)
    }
    await next()
  }
  const apiHostOnly = async (c: Context, next: () => Promise<void>): Promise<Response | void> => {
    if (requestHostKey(c, trustedProxyHops) !== identityHost) {
      return notFound(c)
    }
    await next()
  }

  const clientIp = (c: Context): string => {
    const incoming = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)
      ?.incoming
    return (
      clientIpFrom(
        c.req.header('x-forwarded-for'),
        incoming?.socket?.remoteAddress,
        deps.trustedProxyHops ?? 0
      ) ?? 'unknown'
    )
  }

  const created = (c: Context, row: ArtifactRow, editToken: string): Response => {
    c.header('Cache-Control', 'no-store')
    return c.json(
      {
        artifact: toWireArtifact(row),
        shareUrl: shareUrlFor(publicUrl, row.slug),
        editToken
      },
      201
    )
  }

  const replay = async (
    c: Context,
    accountId: string,
    key: string,
    requestHash: Buffer
  ): Promise<Response> => {
    const existing = await findIdempotency(db, accountId, key)
    if (!existing || !existing.requestSha256.equals(requestHash)) {
      return fail(c, 409, 'idempotency_conflict')
    }
    const artifact = await findArtifactById(db, existing.artifactId)
    if (!artifact || artifact.accountId !== accountId || artifact.deletedAt !== null) {
      return notFound(c)
    }
    // Only the hash is stored, so a retry mints a fresh token and replaces it. The original
    // response's token was never delivered — that is what a replay means — and no long-lived key
    // participates, so rotating the deployment encryption key cannot strand one.
    const editToken = newArtifactEditToken()
    await saveEditToken(db, artifact.id, artifactEditTokenHash(editToken))
    return created(c, artifact, editToken)
  }

  router.use('/v1/artifacts', apiHostOnly)
  router.use('/v1/artifacts/*', apiHostOnly)
  router.use('/v1/artifacts', limitedBody)
  router.use('/v1/artifacts/*', limitedBody)
  router.use('/a/*', pageHostOnly)

  router.get('/v1/artifacts', async (c) => {
    const accountId = await accountOf(c)
    allow(c, `read:${accountId}`, limits.readLimitPerHour, 'account')
    const raw = c.req.query('cursor')
    let cursor: { createdAtKey: string; id: string } | undefined
    if (raw !== undefined) {
      const decoded = decodeArtifactCursor(raw)
      if (!decoded) {
        throw new ArtifactHttpError(400, 'invalid_cursor')
      }
      cursor = decoded
    }
    const rows = await listArtifacts(db, {
      accountId,
      limit: ARTIFACT_PAGE_SIZE + 1,
      ...(cursor ? { cursor } : {})
    })
    const page = rows.slice(0, ARTIFACT_PAGE_SIZE)
    const last = page.at(-1)
    const artifactList = page.map((row) => ({
      artifact: toWireArtifact(row),
      shareUrl: shareUrlFor(publicUrl, row.slug)
    }))
    c.header('Cache-Control', 'no-store')
    return c.json(
      {
        artifacts: artifactList,
        ...(rows.length > ARTIFACT_PAGE_SIZE && last
          ? {
              nextCursor: encodeArtifactCursor({
                createdAtKey: last.createdAtKey,
                id: last.id
              })
            }
          : {})
      },
      200
    )
  })

  router.post('/v1/artifacts', async (c) => {
    const accountId = await accountOf(c)
    allow(c, `write:${accountId}`, limits.writeLimitPerHour, 'account')
    const key = c.req.header('idempotency-key')
    if (!key || !IDEMPOTENCY_KEY.test(key)) {
      throw new ArtifactHttpError(400, 'idempotency_key_required')
    }
    const body = await writeBody(c)
    const requestHash = writeBodyHash(body)
    if (await findIdempotency(db, accountId, key)) {
      return replay(c, accountId, key, requestHash)
    }

    const page = renderArtifactPage(body.contentType, body.content)
    const byteSize = Buffer.byteLength(body.content, 'utf8')
    const file = {
      title: cleanText(body.title ?? ''),
      originalFileName: cleanText(body.fileName),
      sourceContentType: body.contentType as ArtifactSourceContentType,
      byteSize,
      source: body.content,
      page
    }

    const usage = await accountUsage(db, accountId)
    if (
      usage.artifacts >= limits.maxArtifactsPerAccount ||
      usage.bytes + byteSize > limits.maxBytesPerAccount
    ) {
      throw new ArtifactHttpError(413, 'artifact_quota_exceeded')
    }

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const slug = newArtifactSlug()
      await blobs.write({ accountId, slug, version: 1 }, { source: file.source, page: file.page })
      try {
        const outcome = await db.withTransaction(async (tx) => {
          if (!(await lockAccount(tx, accountId))) {
            return { kind: 'gone' as const }
          }
          const current = await accountUsage(tx, accountId)
          if (
            current.artifacts >= limits.maxArtifactsPerAccount ||
            current.bytes + byteSize > limits.maxBytesPerAccount
          ) {
            return { kind: 'quota' as const }
          }
          const artifact = await insertArtifact(tx, {
            accountId,
            slug,
            title: file.title,
            originalFileName: file.originalFileName,
            sourceContentType: file.sourceContentType,
            byteSize,
            lifetimeMs: limits.lifetimeMs
          })
          const editToken = newArtifactEditToken()
          await saveEditToken(tx, artifact.id, artifactEditTokenHash(editToken))
          const recorded = await recordIdempotency(tx, {
            accountId,
            key,
            requestSha256: requestHash,
            artifactId: artifact.id
          })
          if (recorded) {
            return { kind: 'created' as const, artifact, editToken }
          }
          // A concurrent request owns this key: drop this attempt's row in the same transaction.
          await tx.query('DELETE FROM artifacts WHERE id = $1', [artifact.id])
          return { kind: 'conflict' as const }
        })
        if (outcome.kind === 'created') {
          await audit({
            accountId,
            kind: 'artifact_created',
            detail: { slug: outcome.artifact.slug, byteSize, contentType: file.sourceContentType }
          })
          return created(c, outcome.artifact, outcome.editToken)
        }
        await blobs.removeArtifact({ accountId, slug }).catch(() => {})
        if (outcome.kind === 'quota') {
          throw new ArtifactHttpError(413, 'artifact_quota_exceeded')
        }
        if (outcome.kind === 'gone') {
          throw new ArtifactHttpError(401, 'invalid_token')
        }
        return replay(c, accountId, key, requestHash)
      } catch (caught) {
        await blobs.removeArtifact({ accountId, slug }).catch(() => {})
        if (caught instanceof ArtifactHttpError) {
          throw caught
        }
        const code = (caught as { code?: unknown }).code
        const constraint = String((caught as { constraint?: unknown }).constraint ?? '')
        if (code === '23505' && constraint === SLUG_CONSTRAINT) {
          continue
        }
        throw caught
      }
    }
    throw new ArtifactHttpError(503, 'slug_unavailable')
  })

  router.put('/v1/artifacts/:slug', async (c) => {
    const accountId = await accountOf(c)
    allow(c, `write:${accountId}`, limits.writeLimitPerHour, 'account')
    const slug = c.req.param('slug')
    if (!isArtifactSlug(slug)) {
      return notFound(c)
    }
    const body = await writeBody(c)
    const page = renderArtifactPage(body.contentType, body.content)
    const byteSize = Buffer.byteLength(body.content, 'utf8')
    let writtenVersion: number | null = null
    let previousVersion: number | null = null
    try {
      const outcome = await db.withTransaction(async (tx) => {
        const artifact = await findArtifactBySlug(tx, slug, { lock: true })
        if (!artifact || artifact.accountId !== accountId || artifact.deletedAt !== null) {
          return { kind: 'missing' as const }
        }
        const storedHash = await loadEditTokenHash(tx, artifact.id)
        if (!storedHash || !editTokenMatches(c.req.header('x-kairo-edit-token'), storedHash)) {
          return { kind: 'forbidden' as const }
        }
        if (artifact.expiresAt.getTime() <= now()) {
          return { kind: 'expired' as const }
        }
        // Same order as create: the account lock serialises the byte quota across artifacts.
        await lockAccount(tx, accountId)
        const usage = await accountUsage(tx, accountId)
        if (usage.bytes - artifact.byteSize + byteSize > limits.maxBytesPerAccount) {
          return { kind: 'quota' as const }
        }
        const version = artifact.currentVersion + 1
        await blobs.write({ accountId, slug, version }, { source: body.content, page })
        writtenVersion = version
        previousVersion = artifact.currentVersion
        const updated = await bumpArtifactVersion(tx, {
          id: artifact.id,
          version,
          title: cleanText(body.title ?? ''),
          originalFileName: cleanText(body.fileName),
          sourceContentType: body.contentType as ArtifactSourceContentType,
          byteSize,
          lifetimeMs: limits.lifetimeMs
        })
        // A delete committed while this update held the row: nothing to bump any more.
        if (!updated) {
          throw new ArtifactGone()
        }
        return { kind: 'ok' as const, artifact: updated }
      })
      if (outcome.kind === 'missing') {
        return notFound(c)
      }
      if (outcome.kind === 'forbidden') {
        await audit({
          accountId,
          kind: 'artifact_write_rejected',
          detail: { slug, reason: 'edit_token_invalid' }
        })
        return fail(c, 403, 'edit_token_invalid')
      }
      if (outcome.kind === 'expired') {
        return fail(c, 410, 'artifact_expired')
      }
      if (outcome.kind === 'quota') {
        throw new ArtifactHttpError(413, 'artifact_quota_exceeded')
      }
      if (previousVersion !== null) {
        await blobs
          .removeVersion({ accountId, slug, version: previousVersion })
          .catch((caught: unknown) =>
            logger.warn('artifact old version not removed', {
              slug,
              ...errorFields(caught)
            })
          )
      }
      await audit({
        accountId,
        kind: 'artifact_updated',
        detail: { slug, version: outcome.artifact.currentVersion }
      })
      c.header('Cache-Control', 'no-store')
      return c.json(
        {
          artifact: toWireArtifact(outcome.artifact),
          shareUrl: shareUrlFor(publicUrl, slug)
        },
        200
      )
    } catch (caught) {
      if (writtenVersion !== null) {
        await blobs.removeVersion({ accountId, slug, version: writtenVersion }).catch(() => {})
      }
      if (caught instanceof ArtifactGone) {
        return notFound(c)
      }
      throw caught
    }
  })

  router.delete('/v1/artifacts/:slug', async (c) => {
    const accountId = await accountOf(c)
    allow(c, `write:${accountId}`, limits.writeLimitPerHour, 'account')
    const slug = c.req.param('slug')
    if (!isArtifactSlug(slug)) {
      return notFound(c)
    }
    const deleted = await markArtifactDeleted(db, accountId, slug)
    if (deleted === null) {
      return notFound(c)
    }
    await blobs
      .removeArtifact({ accountId, slug })
      .catch((caught: unknown) =>
        logger.warn('artifact blobs not removed', { slug, ...errorFields(caught) })
      )
    await audit({ accountId, kind: 'artifact_deleted', detail: { slug } })
    c.header('Cache-Control', 'no-store')
    return c.body(null, 204)
  })

  router.get('/a/:slug', async (c) => {
    allow(c, `page:${clientIp(c)}`, limits.readLimitPerHour, 'network')
    const slug = c.req.param('slug')
    if (!isArtifactSlug(slug)) {
      return notFound(c)
    }
    const artifact = await findArtifactBySlug(db, slug)
    if (!artifact || artifact.deletedAt !== null) {
      return notFound(c)
    }
    if (artifact.expiresAt.getTime() <= now()) {
      return fail(c, 410, 'artifact_expired')
    }
    const page = await blobs.readPage({
      accountId: artifact.accountId,
      slug,
      version: artifact.currentVersion
    })
    if (page === null) {
      logger.warn('artifact page missing on disk', { slug, version: artifact.currentVersion })
      return notFound(c)
    }
    // allow-scripts lets a published document keep its own behaviour; without allow-same-origin it
    // runs in an opaque origin and can reach neither this service's cookies nor its APIs.
    c.header('Content-Security-Policy', ARTIFACT_PAGE_CSP)
    c.header('Content-Type', 'text/html; charset=utf-8')
    c.header('X-Content-Type-Options', 'nosniff')
    c.header('Referrer-Policy', 'no-referrer')
    c.header('Cache-Control', 'private, max-age=60')
    return c.body(page, 200)
  })

  router.onError((caught, c) => {
    if (caught instanceof RateLimited) {
      return rateLimited(c, caught.decision, caught.scope)
    }
    if (caught instanceof ArtifactHttpError) {
      return fail(c, caught.status, caught.code, caught.extra)
    }
    if (caught instanceof BearerError) {
      return fail(c, caught.status, caught.code)
    }
    if (caught instanceof z.ZodError) {
      return fail(c, 400, 'invalid_request')
    }
    logger.error('artifact request failed', {
      path: c.req.path,
      ...errorFields(caught)
    })
    return fail(c, 500, 'internal')
  })

  return router
}

// The row vanished between the lock and the bump (a concurrent owner delete).
class ArtifactGone extends Error {
  override name = 'ArtifactGone'
}

// Thrown from middleware and mapped by onError, so a rate limit keeps its 429 body and Retry-After.
class RateLimited extends Error {
  override name = 'RateLimited'
  constructor(
    readonly decision: Extract<ReturnType<HourlyRateLimiter['take']>, { allowed: false }>,
    readonly scope: RateLimitScope
  ) {
    super('rate_limited')
  }
}
