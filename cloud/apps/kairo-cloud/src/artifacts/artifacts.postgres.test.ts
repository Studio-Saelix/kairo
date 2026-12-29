import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hono } from 'hono'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  ACCESS_AUDIENCE,
  CONNECTOR_AUDIENCE,
  CONNECTOR_PURPOSE,
  SESSION_PURPOSE,
  loadSigningKeys,
  signJwt,
  type SigningKeys
} from '../auth/signing-keys.js'
import { parseConfig } from '../config.js'
import { latestVersion, loadMigrations, migrate } from '../db/migrate.js'
import { createDatabase, type Database } from '../db/pool.js'
import { createSessionFamily } from '../identity/identity-store.js'
import { createLogger } from '../logger.js'
import { createApp } from '../server.js'
import { createArtifactBlobStore, sweepArtifactBlobs } from './artifact-blob-store.js'
import type { ArtifactLimitOverrides } from './artifact-limits.js'
import { createArtifactRoutes, type ArtifactServiceDeps } from './artifact-service.js'
import { newArtifactSlug } from './artifact-slug.js'
import { ARTIFACT_WIRE_KEYS } from './artifact-wire.js'

const databaseUrl = process.env.TEST_DATABASE_URL
const ISSUER = 'http://127.0.0.1:8080'
const PUBLIC = 'http://127.0.0.1:8081'
const silent = createLogger('error', () => {})
const DAY_MS = 24 * 60 * 60_000

const ARTIFACT_PAGE_CSP = [
  'sandbox allow-scripts',
  "default-src 'none'",
  'img-src data:',
  "style-src 'unsafe-inline'",
  "base-uri 'none'",
  "form-action 'none'",
  "connect-src 'none'"
].join('; ')

function sha256(value: string | Buffer): Buffer {
  return createHash('sha256').update(value).digest()
}

function p256Material(): string {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  return privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
}

// oxlint-disable-next-line typescript/no-explicit-any -- SAFETY: test JSON payloads are asserted through these dynamic records.
type Json = Record<string, any>

describe.skipIf(!databaseUrl)('artifacts against PostgreSQL', () => {
  const schema = `kairo_artifacts_test_${randomBytes(6).toString('hex')}`
  let admin: Database
  let db: Database
  let keys: SigningKeys
  let blobs: ReturnType<typeof createArtifactBlobStore>
  let root: string
  let deps: ArtifactServiceDeps
  let app: ReturnType<typeof createApp>
  let accountA: string
  let accountB: string
  let tokenA: string
  let tokenB: string

  const appWith = (limits: ArtifactLimitOverrides): ReturnType<typeof createApp> =>
    createApp({
      version: 'test',
      db,
      expectedMigration: latestVersion(loadMigrations()),
      logger: silent,
      artifacts: createArtifactRoutes({ ...deps, limits })
    })

  // A stand-in identity route proves which origin reaches it without needing the real sign-in stack.
  const identityStub = new Hono().get('/v1/desktop/auth/authorize', (c) => c.text('sign-in'))

  const appWithHosts = (trustedProxyHops = 0): ReturnType<typeof createApp> =>
    createApp({
      version: 'test',
      db,
      expectedMigration: latestVersion(loadMigrations()),
      logger: silent,
      identity: identityStub,
      artifacts: createArtifactRoutes({ ...deps, trustedProxyHops }),
      hosts: {
        identity: new URL(ISSUER).host,
        artifacts: new URL(PUBLIC).host,
        trustedProxyHops
      }
    })

  // app.request() does not add a Host header, so tests set the one a proxy would forward.
  const withHost = (host: string, init: RequestInit = {}): RequestInit => {
    const headers: Record<string, string> = {}
    if (init.headers) {
      Object.assign(headers, init.headers)
    }
    headers.host = host
    return { ...init, headers }
  }

  const api = async (
    target: ReturnType<typeof createApp>,
    path: string,
    init: RequestInit = {}
  ): Promise<Response> => target.request(new URL(path, ISSUER), withHost('127.0.0.1:8080', init))

  const page = async (slug: string, query = ''): Promise<Response> =>
    app.request(new URL(`/a/${slug}${query}`, PUBLIC), withHost('127.0.0.1:8081'))

  const authHeaders = (token: string): Record<string, string> => ({
    authorization: `Bearer ${token}`
  })

  const post = (
    target: ReturnType<typeof createApp>,
    token: string,
    body: Json,
    key = randomBytes(12).toString('hex')
  ): Promise<Response> =>
    api(target, '/v1/artifacts', {
      method: 'POST',
      headers: {
        ...authHeaders(token),
        'content-type': 'application/json',
        'idempotency-key': key
      },
      body: JSON.stringify(body)
    })

  const put = (
    target: ReturnType<typeof createApp>,
    token: string,
    editToken: string | undefined,
    slug: string,
    body: Json
  ): Promise<Response> =>
    api(target, `/v1/artifacts/${slug}`, {
      method: 'PUT',
      headers: {
        ...authHeaders(token),
        'content-type': 'application/json',
        ...(editToken === undefined ? {} : { 'x-kairo-edit-token': editToken })
      },
      body: JSON.stringify(body)
    })

  const remove = (target: ReturnType<typeof createApp>, token: string, slug: string) =>
    api(target, `/v1/artifacts/${slug}`, { method: 'DELETE', headers: authHeaders(token) })

  const list = (target: ReturnType<typeof createApp>, token: string, cursor?: string) =>
    api(target, `/v1/artifacts${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, {
      headers: authHeaders(token)
    })

  const html = (content: string, fileName = 'note.html', title?: string): Json => ({
    content,
    contentType: 'text/html',
    fileName,
    ...(title ? { title } : {})
  })

  const sessionToken = async (accountId: string, now = Date.now()): Promise<string> => {
    const access = await signJwt(keys, {
      audience: ACCESS_AUDIENCE,
      purpose: SESSION_PURPOSE,
      subject: accountId,
      issuer: ISSUER,
      expiresInSeconds: 300,
      now
    })
    await db.withTransaction((tx) =>
      createSessionFamily(tx, {
        accountId,
        clientId: 'orca-desktop',
        machine: null,
        refreshTokenHash: sha256(randomBytes(8)),
        refreshTokenCiphertext: Buffer.from([0]),
        refreshExpiresInSeconds: 3600,
        accessJti: access.jti,
        accessExpiresAt: new Date(access.expiresAt),
        userAgent: null,
        ip: null
      })
    )
    return access.token
  }

  beforeAll(async () => {
    const url = new URL(databaseUrl as string)
    admin = createDatabase(url.href, silent)
    await admin.query(`CREATE SCHEMA ${schema}`)
    url.searchParams.set('options', `-c search_path=${schema},public`)
    db = createDatabase(url.href, silent)
    await migrate(db, loadMigrations())

    const material = p256Material()
    parseConfig({
      PUBLIC_BASE_URL: ISSUER,
      KAIRO_ARTIFACTS_PUBLIC_URL: PUBLIC,
      DATABASE_URL: databaseUrl as string,
      SESSION_SIGNING_KEY: material,
      SESSION_SIGNING_KEY_ID: 'test-1',
      TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64')
    })
    keys = loadSigningKeys({ kid: 'test-1', material }, undefined)
    root = await mkdtemp(join(tmpdir(), 'kairo-artifacts-'))
    blobs = createArtifactBlobStore(root)
    deps = {
      db,
      logger: silent,
      keys,
      issuer: ISSUER,
      publicUrl: PUBLIC,
      blobs
    }
    // The suite exercises behaviour, not the hour budget; the limit tests build their own app.
    app = appWith({
      writeLimitPerHour: 10_000,
      readLimitPerHour: 10_000,
      maxArtifactsPerAccount: 1_000
    })
  }, 60_000)

  afterAll(async () => {
    await db?.close()
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await admin?.close()
    if (root !== undefined) {
      await rm(root, { recursive: true, force: true })
    }
  })

  beforeEach(async () => {
    await db.query(
      `TRUNCATE artifact_idempotency, artifact_edit_tokens, artifacts, audit_events,
         refresh_tokens, session_families, sessions, auth_codes, machines, accounts
       RESTART IDENTITY CASCADE`
    )
    const inserted = await db.query(
      `INSERT INTO accounts (email, password_hash, totp_secret)
       VALUES ('a@example.test', 'x', '\\x00'), ('b@example.test', 'x', '\\x00')
       RETURNING id, email`
    )
    accountA = String(inserted.rows.find((row) => row.email === 'a@example.test')?.id)
    accountB = String(inserted.rows.find((row) => row.email === 'b@example.test')?.id)
    tokenA = await sessionToken(accountA)
    tokenB = await sessionToken(accountB)
    if (root !== undefined) {
      for (const entry of await readdir(root).catch(() => [])) {
        await rm(join(root, entry), { recursive: true, force: true })
      }
    }
  })

  it('creates, lists, updates and deletes with the exact wire shape', async () => {
    const created = await post(app, tokenA, html('<h1>First</h1>', 'note.html', 'First note'))
    expect(created.status).toBe(201)
    expect(created.headers.get('cache-control')).toBe('no-store')
    const createdBody = (await created.json()) as Json
    expect(Object.keys(createdBody).sort()).toEqual(['artifact', 'editToken', 'shareUrl'])
    expect(Object.keys(createdBody.artifact).sort()).toEqual([...ARTIFACT_WIRE_KEYS].sort())
    const slug = createdBody.artifact.slug as string
    expect(slug).toMatch(/^[a-z2-7]{26}$/)
    expect(createdBody.artifact).toMatchObject({
      version: 1,
      title: 'First note',
      originalFileName: 'note.html',
      sourceContentType: 'text/html',
      renderedContentType: 'text/html',
      deletedAt: null
    })
    expect(createdBody.shareUrl).toBe(`${PUBLIC}/a/${slug}`)
    const editToken = createdBody.editToken as string
    expect(editToken.length).toBeGreaterThan(30)

    const listed = await list(app, tokenA)
    expect(listed.status).toBe(200)
    const listedBody = (await listed.json()) as Json
    expect(Object.keys(listedBody)).toEqual(['artifacts'])
    expect(listedBody.artifacts).toHaveLength(1)
    expect(Object.keys(listedBody.artifacts[0]).sort()).toEqual(['artifact', 'shareUrl'])
    expect(listedBody.artifacts[0].artifact.slug).toBe(slug)

    const updated = await put(app, tokenA, editToken, slug, html('<h1>Second</h1>'))
    expect(updated.status).toBe(200)
    const updatedBody = (await updated.json()) as Json
    expect(Object.keys(updatedBody).sort()).toEqual(['artifact', 'shareUrl'])
    expect(updatedBody.artifact).toMatchObject({ slug, title: null, originalFileName: 'note.html' })
    expect(updatedBody.artifact.updatedAt >= createdBody.artifact.updatedAt).toBe(true)

    const served = await page(slug)
    expect(served.status).toBe(200)
    expect(await served.text()).toContain('<h1>Second</h1>')

    const deleted = await remove(app, tokenA, slug)
    expect(deleted.status).toBe(204)
    expect(await deleted.text()).toBe('')
    expect(((await (await list(app, tokenA)).json()) as Json).artifacts).toEqual([])
    expect((await page(slug)).status).toBe(404)
  })

  it('replays an identical Idempotency-Key as the same row with a usable edit token', async () => {
    const key = randomBytes(12).toString('hex')
    const body = html('<p>once</p>')
    const first = (await (await post(app, tokenA, body, key)).json()) as Json
    const second = await post(app, tokenA, body, key)
    expect(second.status).toBe(201)
    const replayBody = (await second.json()) as Json
    expect(replayBody.artifact.slug).toBe(first.artifact.slug)
    // Only the hash is stored, so the retry minted a new token; the original was never delivered.
    expect(replayBody.editToken).not.toBe(first.editToken)
    expect(
      (
        await put(
          app,
          tokenA,
          replayBody.editToken as string,
          replayBody.artifact.slug as string,
          html('<p>replayed</p>')
        )
      ).status
    ).toBe(200)
    const rows = await db.query('SELECT count(*)::int AS n FROM artifacts')
    expect(rows.rows[0]?.n).toBe(1)
  })

  it('keeps an outstanding edit token valid when the deployment encryption key rotates', async () => {
    const created = (await (await post(app, tokenA, html('<p>before rotation</p>'))).json()) as Json
    const slug = created.artifact.slug as string
    // A routes instance still carrying the old derivation input must ignore it: the token is random
    // and only its hash is stored, so TOKEN_ENCRYPTION_KEY rotation cannot strand an outstanding one.
    const rotated = createApp({
      version: 'test',
      db,
      expectedMigration: latestVersion(loadMigrations()),
      logger: silent,
      artifacts: createArtifactRoutes({
        ...deps,
        editTokenSecret: randomBytes(32)
      } as ArtifactServiceDeps)
    })
    const updated = await put(
      rotated,
      tokenA,
      created.editToken as string,
      slug,
      html('<p>after rotation</p>')
    )
    expect(updated.status).toBe(200)
    expect(await (await page(slug)).text()).toContain('after rotation')
  })

  it('refuses the same key with a different body and keeps the original', async () => {
    const key = randomBytes(12).toString('hex')
    const first = (await (await post(app, tokenA, html('<p>original</p>'), key)).json()) as Json
    const conflict = await post(app, tokenA, html('<p>different</p>'), key)
    expect(conflict.status).toBe(409)
    expect(await conflict.json()).toEqual({ code: 'idempotency_conflict' })
    const rows = await db.query('SELECT slug FROM artifacts')
    expect(rows.rows.map((row) => row.slug)).toEqual([first.artifact.slug])
    expect(await (await page(first.artifact.slug as string)).text()).toContain('original')
  })

  it('pages 120 rows over three cursors with no gaps or duplicates despite a concurrent insert', async () => {
    const slugs: string[] = []
    for (let index = 0; index < 120; index += 1) {
      const response = await post(app, tokenA, html(`<p>row ${index}</p>`))
      expect(response.status).toBe(201)
      slugs.push(((await response.json()) as Json).artifact.slug as string)
    }

    const seen: string[] = []
    let cursor: string | undefined
    let pages = 0
    const first = (await (await list(app, tokenA)).json()) as Json
    expect(first.artifacts).toHaveLength(50)
    seen.push(...first.artifacts.map((item: Json) => item.artifact.slug as string))
    cursor = first.nextCursor as string | undefined
    pages += 1

    // Inserted after the first page was read: newer than the cursor, so it must not disturb paging.
    const concurrent = (await (await post(app, tokenA, html('<p>concurrent</p>'))).json()) as Json
    const concurrentSlug = concurrent.artifact.slug as string

    while (cursor !== undefined) {
      const response = await list(app, tokenA, cursor)
      expect(response.status).toBe(200)
      const body = (await response.json()) as Json
      if (body.nextCursor !== undefined) {
        expect(body.artifacts).toHaveLength(50)
      }
      seen.push(...body.artifacts.map((item: Json) => item.artifact.slug as string))
      cursor = body.nextCursor as string | undefined
      pages += 1
      expect(pages).toBeLessThanOrEqual(4)
    }

    expect(pages).toBe(3)
    expect(new Set(seen).size).toBe(seen.length)
    expect(seen).toHaveLength(120)
    expect(slugs.every((slug) => seen.includes(slug))).toBe(true)
    expect(seen).not.toContain(concurrentSlug)
  })

  it('scopes every by-slug route to the account and never answers 403 for a foreign slug', async () => {
    const slug = ((await (await post(app, tokenA, html('<p>a</p>'))).json()) as Json).artifact
      .slug as string
    expect(((await (await list(app, tokenB)).json()) as Json).artifacts).toEqual([])
    const foreignPut = await put(app, tokenB, 'irrelevant', slug, html('<p>b</p>'))
    expect(foreignPut.status).toBe(404)
    expect(await foreignPut.json()).toEqual({ code: 'artifact_not_found' })
    const foreignDelete = await remove(app, tokenB, slug)
    expect(foreignDelete.status).toBe(404)
    expect(await foreignDelete.json()).toEqual({ code: 'artifact_not_found' })
    expect(await (await page(slug)).text()).toContain('<p>a</p>')
  })

  it('rejects a missing, expired or connector session with 401 and leaks nothing', async () => {
    const missing = await list(app, '')
    expect(missing.status).toBe(401)
    expect(await missing.json()).toEqual({ code: 'invalid_token' })

    // Signed half an hour ago with a 5-minute life: no session row is needed, the token is stale.
    const expired = (
      await signJwt(keys, {
        audience: ACCESS_AUDIENCE,
        purpose: SESSION_PURPOSE,
        subject: accountA,
        issuer: ISSUER,
        expiresInSeconds: 300,
        now: Date.now() - 30 * 60_000
      })
    ).token
    const stale = await list(app, expired)
    expect(stale.status).toBe(401)
    expect(Object.keys((await stale.json()) as Json)).toEqual(['code'])

    const connector = await signJwt(keys, {
      audience: CONNECTOR_AUDIENCE,
      purpose: CONNECTOR_PURPOSE,
      subject: accountA,
      issuer: ISSUER,
      expiresInSeconds: 300,
      extraClaims: { mid: 'machine-1' }
    })
    const reused = await list(app, connector.token)
    expect(reused.status).toBe(401)
    expect(Object.keys((await reused.json()) as Json)).toEqual(['code'])
  })

  it('refuses a wrong or foreign edit token and leaves the artifact unchanged', async () => {
    const mine = (await (await post(app, tokenA, html('<p>mine</p>'))).json()) as Json
    const other = (await (await post(app, tokenA, html('<p>other</p>'))).json()) as Json
    const wrong = await put(app, tokenA, 'not-the-token', mine.artifact.slug, html('<p>hijack</p>'))
    expect(wrong.status).toBe(403)
    expect(await wrong.json()).toEqual({ code: 'edit_token_invalid' })
    const foreign = await put(
      app,
      tokenA,
      other.editToken as string,
      mine.artifact.slug,
      html('<p>hijack</p>')
    )
    expect(foreign.status).toBe(403)
    expect(await (await page(mine.artifact.slug as string)).text()).toContain('mine')
  })

  it('refuses content over 10 MiB and a request over 11 MiB without storing anything', async () => {
    const oversized = await post(app, tokenA, html('a'.repeat(10 * 1024 * 1024 + 1)))
    expect(oversized.status).toBe(413)
    expect(await oversized.json()).toEqual({ code: 'content_too_large' })
    expect(((await (await list(app, tokenA)).json()) as Json).artifacts).toEqual([])

    const hugeRequest = await api(app, '/v1/artifacts', {
      method: 'POST',
      headers: {
        ...authHeaders(tokenA),
        'content-type': 'application/json',
        'idempotency-key': 'huge'
      },
      body: JSON.stringify({ content: 'a'.repeat(11 * 1024 * 1024), contentType: 'text/html' })
    })
    expect(hugeRequest.status).toBe(413)
    expect(await hugeRequest.json()).toEqual({ code: 'payload_too_large' })

    expect((await db.query('SELECT count(*)::int AS n FROM artifacts')).rows[0]?.n).toBe(0)
    expect(await readdir(join(root, accountA)).catch(() => [])).toEqual([])
  })

  it('accepts only text/html and text/markdown', async () => {
    for (const contentType of ['image/png', 'application/zip', 'text/plain']) {
      const response = await post(app, tokenA, {
        content: 'binary',
        contentType,
        fileName: 'file.bin'
      })
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ code: 'invalid_request' })
    }
    expect((await db.query('SELECT count(*)::int AS n FROM artifacts')).rows[0]?.n).toBe(0)
  })

  it('serves artifact pages with sandbox headers, no cookie, and never from the identity host', async () => {
    const slug = ((await (await post(app, tokenA, html('<p>hi</p>'))).json()) as Json).artifact
      .slug as string
    const response = await page(slug, '?embed=1')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-security-policy')).toBe(ARTIFACT_PAGE_CSP)
    expect(response.headers.get('content-security-policy')).not.toContain('allow-same-origin')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('referrer-policy')).toBe('no-referrer')
    expect(response.headers.get('cache-control')).toBe('private, max-age=60')
    expect(response.headers.get('set-cookie')).toBeNull()

    // ?embed=1 is the desktop preview's marker; the server treats it like any other page request.
    const plain = await page(slug)
    expect(plain.headers.get('content-security-policy')).toBe(ARTIFACT_PAGE_CSP)

    // Artifact HTML is never served from the identity origin (the auth cookie is Path=/).
    const sameOrigin = await app.request(new URL(`/a/${slug}`, ISSUER), withHost('127.0.0.1:8080'))
    expect(sameOrigin.status).toBe(404)
    const apiOnPublicHost = await app.request(
      new URL('/v1/artifacts', PUBLIC),
      withHost('127.0.0.1:8081', { headers: authHeaders(tokenA) })
    )
    expect(apiOnPublicHost.status).toBe(404)
    const apiOnIdentityHost = await list(app, tokenA)
    expect(apiOnIdentityHost.status).toBe(200)
  })

  it('serves identity routes only on the identity host and pages only on the artifacts host', async () => {
    const gated = appWithHosts()
    const slug = ((await (await post(app, tokenA, html('<p>hi</p>'))).json()) as Json).artifact
      .slug as string
    const identityOnArtifactsHost = await gated.request(
      new URL('/v1/desktop/auth/authorize', PUBLIC),
      withHost('127.0.0.1:8081')
    )
    expect(identityOnArtifactsHost.status).toBe(404)
    expect(await identityOnArtifactsHost.json()).toEqual({ error: 'not_found' })
    const identityOnIdentityHost = await gated.request(
      new URL('/v1/desktop/auth/authorize', ISSUER),
      withHost('127.0.0.1:8080')
    )
    expect(identityOnIdentityHost.status).toBe(200)

    const pageOnArtifactsHost = await gated.request(
      new URL(`/a/${slug}`, PUBLIC),
      withHost('127.0.0.1:8081')
    )
    expect(pageOnArtifactsHost.status).toBe(200)
    expect(
      (await gated.request(new URL(`/a/${slug}`, ISSUER), withHost('127.0.0.1:8080'))).status
    ).toBe(404)

    // No Host and no trusted forwarded host is a miss in both directions, never an implicit identity.
    const headerlessPage = await gated.request(new URL(`/a/${slug}`, PUBLIC))
    expect(headerlessPage.status).toBe(404)
    expect(await headerlessPage.json()).toEqual({ code: 'artifact_not_found' })
    expect(
      (await gated.request(new URL('/v1/artifacts', ISSUER), { headers: authHeaders(tokenA) }))
        .status
    ).toBe(404)
    expect((await gated.request(new URL('/v1/desktop/auth/authorize', ISSUER))).status).toBe(404)

    // A third hostname pointed at the same process reaches neither surface.
    expect(
      (
        await gated.request(
          new URL('/v1/desktop/auth/authorize', ISSUER),
          withHost('other.example.test')
        )
      ).status
    ).toBe(404)
    expect(
      (await gated.request(new URL(`/a/${slug}`, PUBLIC), withHost('other.example.test'))).status
    ).toBe(404)
  })

  it('trusts X-Forwarded-Host only from the configured proxy hop', async () => {
    const slug = ((await (await post(app, tokenA, html('<p>tunnel</p>'))).json()) as Json).artifact
      .slug as string
    const tunnel = appWithHosts(1)
    const forwardedPage = await tunnel.request(new URL(`/a/${slug}`, PUBLIC), {
      headers: { 'x-forwarded-host': '127.0.0.1:8081' }
    })
    expect(forwardedPage.status).toBe(200)
    const forwardedWrongHost = await tunnel.request(new URL(`/a/${slug}`, PUBLIC), {
      headers: { 'x-forwarded-host': '127.0.0.1:8080' }
    })
    expect(forwardedWrongHost.status).toBe(404)
    const forwardedIdentity = await tunnel.request(new URL('/v1/desktop/auth/authorize', ISSUER), {
      headers: { 'x-forwarded-host': '127.0.0.1:8080' }
    })
    expect(forwardedIdentity.status).toBe(200)

    // With no trusted proxy configured, the same header is caller-controlled and ignored.
    const direct = appWithHosts(0)
    const spoofed = await direct.request(new URL(`/a/${slug}`, PUBLIC), {
      headers: { 'x-forwarded-host': '127.0.0.1:8081' }
    })
    expect(spoofed.status).toBe(404)
  })

  it('sanitises Markdown and HTML so no handler or script survives', async () => {
    const markdown = await post(app, tokenA, {
      content:
        '# Title\n\n<script>alert(1)</script>\n\n<img src="x" onerror="alert(2)">\n\n[link](javascript:alert(3))',
      contentType: 'text/markdown',
      fileName: 'note.md'
    })
    expect(markdown.status).toBe(201)
    const markdownBody = (await markdown.json()) as Json
    expect(markdownBody.artifact.renderedContentType).toBe('text/html')
    const rendered = await (await page(markdownBody.artifact.slug as string)).text()
    expect(rendered).toContain('<h1>Title</h1>')
    expect(rendered).not.toContain('<script')
    expect(rendered).not.toContain('onerror')
    expect(rendered).not.toContain('javascript:')

    const raw = (await (
      await post(app, tokenA, html('<p onclick="x()">x</p><script>x()</script>'))
    ).json()) as Json
    const rawPage = await (await page(raw.artifact.slug as string)).text()
    expect(rawPage).not.toContain('onclick')
    expect(rawPage).not.toContain('<script')
  })

  it('answers 410 for an expired link and 404 for a deleted one, while the owner can still delete', async () => {
    const expired = (await (await post(app, tokenA, html('<p>old</p>'))).json()) as Json
    await db.query(
      `UPDATE artifacts SET expires_at = now() - interval '1 minute' WHERE slug = $1`,
      [expired.artifact.slug]
    )
    const expiredPage = await page(expired.artifact.slug as string)
    expect(expiredPage.status).toBe(410)
    expect(await expiredPage.json()).toEqual({ code: 'artifact_expired' })
    const expiredUpdate = await put(
      app,
      tokenA,
      expired.editToken as string,
      expired.artifact.slug,
      html('<p>new</p>')
    )
    expect(expiredUpdate.status).toBe(410)
    expect((await remove(app, tokenA, expired.artifact.slug as string)).status).toBe(204)

    const deleted = (await (await post(app, tokenA, html('<p>gone</p>'))).json()) as Json
    expect((await remove(app, tokenA, deleted.artifact.slug as string)).status).toBe(204)
    expect((await page(deleted.artifact.slug as string)).status).toBe(404)
    expect((await remove(app, tokenA, deleted.artifact.slug as string)).status).toBe(404)
  })

  it('answers 10k slug guesses with no hit and a rate limit', async () => {
    const limited = appWith({ readLimitPerHour: 600 })
    const statuses = new Map<number, number>()
    for (let index = 0; index < 10_000; index += 1) {
      const response = await limited.request(
        new URL(`/a/${newArtifactSlug()}`, PUBLIC),
        withHost('127.0.0.1:8081')
      )
      statuses.set(response.status, (statuses.get(response.status) ?? 0) + 1)
    }
    expect(statuses.get(200) ?? 0).toBe(0)
    expect(statuses.get(404)).toBe(600)
    expect(statuses.get(429)).toBe(9_400)
  }, 60_000)

  it('enforces the artifact count and byte quota with 413', async () => {
    const counted = appWith({ maxArtifactsPerAccount: 2 })
    expect((await post(counted, tokenA, html('<p>1</p>'))).status).toBe(201)
    expect((await post(counted, tokenA, html('<p>2</p>'))).status).toBe(201)
    const third = await post(counted, tokenA, html('<p>3</p>'))
    expect(third.status).toBe(413)
    expect(await third.json()).toEqual({ code: 'artifact_quota_exceeded' })

    const sized = appWith({ maxBytesPerAccount: 64 })
    const tooBig = await post(sized, tokenA, html(`<p>${'x'.repeat(100)}</p>`))
    expect(tooBig.status).toBe(413)
    expect(await tooBig.json()).toEqual({ code: 'artifact_quota_exceeded' })
  })

  it('answers the exact 429 shape the client parses', async () => {
    const limited = appWith({ writeLimitPerHour: 2 })
    expect((await post(limited, tokenA, html('<p>1</p>'))).status).toBe(201)
    expect((await post(limited, tokenA, html('<p>2</p>'))).status).toBe(201)
    const third = await post(limited, tokenA, html('<p>3</p>'))
    expect(third.status).toBe(429)
    expect(Number(third.headers.get('retry-after'))).toBeGreaterThan(0)
    const body = (await third.json()) as Json
    expect(Object.keys(body).sort()).toEqual(
      ['code', 'limit', 'message', 'resetAt', 'retryAfterSeconds', 'scope', 'windowSeconds'].sort()
    )
    expect(body).toMatchObject({
      code: 'artifact_rate_limited',
      scope: 'account',
      limit: 2,
      windowSeconds: 3600
    })
    expect(body.retryAfterSeconds).toBeGreaterThan(0)
    expect(Number.isFinite(Date.parse(body.resetAt as string))).toBe(true)
  })

  it('hides a create whose database commit failed and sweeps the orphan', async () => {
    const brokenDb: Database = {
      query: (text, values) => db.query(text, values),
      withTransaction: () =>
        new Promise((_resolve, reject) => reject(new Error('database unavailable'))),
      close: async () => {}
    }
    const broken = createApp({
      version: 'test',
      db: brokenDb,
      expectedMigration: latestVersion(loadMigrations()),
      logger: silent,
      artifacts: createArtifactRoutes({ ...deps, db: brokenDb })
    })
    const failed = await post(broken, tokenA, html('<p>never</p>'))
    expect(failed.status).toBe(500)
    expect((await db.query('SELECT count(*)::int AS n FROM artifacts')).rows[0]?.n).toBe(0)
    expect(await readdir(join(root, accountA)).catch(() => [])).toEqual([])

    // A crash between the rename and the commit leaves a directory no row names; the sweep removes it.
    const orphan = newArtifactSlug()
    await blobs.write(
      { accountId: accountA, slug: orphan, version: 1 },
      { source: '<p>orphan</p>', page: '<p>orphan</p>' }
    )
    const counts = await sweepArtifactBlobs(db, blobs, Date.now() + 8 * DAY_MS)
    expect(counts.artifacts).toBe(1)
    expect(await readdir(join(root, accountA))).toEqual([])
  })

  it('removes superseded versions, keeps the current one, and stores only the token hash', async () => {
    const created = (await (await post(app, tokenA, html('<p>v1</p>'))).json()) as Json
    const slug = created.artifact.slug as string
    const updated = await put(app, tokenA, created.editToken as string, slug, html('<p>v2</p>'))
    expect(updated.status).toBe(200)
    expect(await (await page(slug)).text()).toContain('v2')
    expect(await readdir(join(root, accountA, slug))).toEqual(['v2'])

    const artifactId = String(
      (await db.query('SELECT id FROM artifacts WHERE slug = $1', [slug])).rows[0]?.id
    )
    const storedHash = (
      await db.query('SELECT token_hash FROM artifact_edit_tokens WHERE artifact_id = $1', [
        artifactId
      ])
    ).rows[0]?.token_hash as Buffer
    expect(storedHash.equals(Buffer.from(created.editToken as string))).toBe(false)
    expect(storedHash.equals(sha256(created.editToken as string))).toBe(true)

    await sweepArtifactBlobs(db, blobs, Date.now() + 8 * DAY_MS)
    expect(await readdir(join(root, accountA, slug))).toEqual(['v2'])
  })
})
