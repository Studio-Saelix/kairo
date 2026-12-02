import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  ACCESS_AUDIENCE,
  SESSION_PURPOSE,
  loadSigningKeys,
  signJwt,
  type SigningKeys
} from '../auth/signing-keys.js'
import { latestVersion, loadMigrations, migrate } from '../db/migrate.js'
import { createDatabase, type Database } from '../db/pool.js'
import { createSessionFamily } from '../identity/identity-store.js'
import { createLogger } from '../logger.js'
import { createApp } from '../server.js'
import {
  TAR_END,
  bundleArchive,
  gzip,
  legacyManifest,
  policyMultipart,
  rawTar,
  sha256Hex,
  skillArchive,
  skillFiles
} from './skill-archive-fixture.js'
import { createSkillRoutes, sweepSkillStorage } from './skill-service.js'
import { deriveSkillSecrets } from './skill-signing.js'
import { createSkillBlobStore } from './skill-storage.js'

const databaseUrl = process.env.TEST_DATABASE_URL
const ISSUER = 'http://127.0.0.1:8080'
const silent = createLogger('error', () => {})
const PASSWORD = 'x'

function p256Material(): string {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  return privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
}

type Json = Record<string, any>

describe.skipIf(!databaseUrl)('skill sharing against PostgreSQL', () => {
  const schema = `kairo_skills_test_${randomBytes(6).toString('hex')}`
  let admin: Database
  let db: Database
  let keys: SigningKeys
  let material: string
  let blobs: ReturnType<typeof createSkillBlobStore>
  let root: string
  let app: ReturnType<typeof createApp>
  let clock: number
  let accountA: string
  let accountB: string
  let tokenA: string
  let tokenB: string

  const buildApp = (overrides: { quota?: { maxPackagesPerAccount: number; maxBytesPerAccount: number } } = {}) =>
    createApp({
      version: 'test',
      db,
      expectedMigration: latestVersion(loadMigrations()),
      logger: silent,
      skills: createSkillRoutes({
        db,
        logger: silent,
        keys,
        issuer: ISSUER,
        blobs,
        quota: overrides.quota ?? { maxPackagesPerAccount: 100, maxBytesPerAccount: 1024 * 1024 * 1024 },
        secrets: deriveSkillSecrets(material),
        now: () => clock
      })
    })

  // app.request() does not add a Host header, so every call names the one a proxy would forward.
  const call = (target: ReturnType<typeof createApp>, path: string, init: RequestInit = {}) =>
    target.request(new URL(path, ISSUER), {
      ...init,
      headers: {
        host: '127.0.0.1:8080',
        ...((init.headers as Record<string, string> | undefined) ?? {})
      }
    })

  const api = async (path: string, init: RequestInit = {}): Promise<Response> =>
    call(app, path, init)

  const auth = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` })

  const sessionToken = async (accountId: string): Promise<string> => {
    const access = await signJwt(keys, {
      audience: ACCESS_AUDIENCE,
      purpose: SESSION_PURPOSE,
      subject: accountId,
      issuer: ISSUER,
      expiresInSeconds: 300,
      now: clock
    })
    await db.withTransaction((tx) =>
      createSessionFamily(tx, {
        accountId,
        refreshTokenHash: randomBytes(32),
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

  const mint = (token: string, archive: Buffer, key = randomBytes(12).toString('hex')) =>
    api('/v1/skill-packages/uploads', {
      method: 'POST',
      headers: { ...auth(token), 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify({
        expectedArchiveSha256: sha256Hex(archive),
        expectedCompressedBytes: archive.length
      })
    })

  const uploadToPolicy = async (policy: { url: string; fields: Record<string, string> }, archive: Buffer) => {
    const { body, contentType } = policyMultipart(policy.fields, archive)
    return api(policy.url, {
      method: 'POST',
      headers: { 'content-type': contentType, 'content-length': String(body.length) },
      body
    })
  }

  const finalize = (
    token: string,
    uploadId: string,
    releaseNotes = '',
    key: string = uploadId
  ) =>
    api(`/v1/skill-packages/uploads/${uploadId}/finalize`, {
      method: 'POST',
      headers: { ...auth(token), 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify({ releaseNotes })
    })

  const publish = async (
    token: string,
    archive: Buffer,
    options: { releaseNotes?: string; idempotencyKey?: string } = {}
  ) => {
    const minted = await mint(token, archive)
    expect(minted.status).toBe(201)
    const mintedBody = (await minted.json()) as Json
    const uploaded = await uploadToPolicy(mintedBody.upload.policy, archive)
    expect(uploaded.status).toBe(200)
    const finalized = await finalize(
      token,
      mintedBody.upload.id as string,
      options.releaseNotes ?? 'first',
      options.idempotencyKey ?? (mintedBody.upload.id as string)
    )
    return { uploadId: mintedBody.upload.id as string, response: finalized }
  }

  const archiveFor = (name: string, packageId = randomUUID(), versionId = randomUUID()) =>
    bundleArchive({
      packageId,
      versionId,
      bundleName: name,
      description: `${name} description`,
      skills: [
        {
          id: 'skill-1',
          name: 'demo',
          description: 'demo',
          files: skillFiles([{ path: 'README.md', bytes: Buffer.from(`# ${name}\n`, 'utf8') }])
        }
      ]
    })

  const createShare = (token: string, packageId: string, key = randomBytes(12).toString('hex')) =>
    api(`/v1/skill-packages/${packageId}/shares`, {
      method: 'POST',
      headers: { ...auth(token), 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify({})
    })

  const shareVersion = async (shareId: string) =>
    api(`/v1/skill-shares/${shareId}`, { headers: {} })

  const shareGrant = (shareId: string, body: Json = {}) =>
    api(`/v1/skill-shares/${shareId}/download-grants`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    })

  beforeAll(async () => {
    const url = new URL(databaseUrl as string)
    admin = createDatabase(url.href, silent)
    await admin.query(`CREATE SCHEMA ${schema}`)
    url.searchParams.set('options', `-c search_path=${schema},public`)
    db = createDatabase(url.href, silent)
    await migrate(db, loadMigrations())

    material = p256Material()
    keys = loadSigningKeys({ kid: 'test-1', material }, undefined)
    root = await mkdtemp(join(tmpdir(), 'kairo-skills-'))
    blobs = createSkillBlobStore(root)
    await blobs.prepare()
    clock = Date.now()
    app = buildApp()
  }, 60_000)

  afterAll(async () => {
    await db?.close()
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await admin?.close()
    if (root !== undefined) await rm(root, { recursive: true, force: true })
  })

  beforeEach(async () => {
    await db.query(
      `TRUNCATE skill_idempotency, skill_shares, skill_package_uploads, skill_package_versions,
         skill_packages, audit_events, refresh_tokens, session_families, sessions, auth_codes,
         machines, accounts
       RESTART IDENTITY CASCADE`
    )
    const inserted = await db.query(
      `INSERT INTO accounts (email, password_hash, totp_secret)
       VALUES ('a@example.test', '${PASSWORD}', '\\x00'), ('b@example.test', '${PASSWORD}', '\\x00')
       RETURNING id, email`
    )
    accountA = String(inserted.rows.find((row) => row.email === 'a@example.test')?.id)
    accountB = String(inserted.rows.find((row) => row.email === 'b@example.test')?.id)
    tokenA = await sessionToken(accountA)
    tokenB = await sessionToken(accountB)
    clock = Date.now()
    app = buildApp()
    for (const entry of await readdir(root)) {
      await rm(join(root, entry), { recursive: true, force: true })
    }
    await blobs.prepare()
  })

  it('publishes, reads back and serves the exact wire shapes', async () => {
    const archive = archiveFor('demo-skill')
    const published = await publish(tokenA, archive, { releaseNotes: 'v1 notes' })
    expect(published.response.status).toBe(201)
    const body = (await published.response.json()) as Json
    expect(Object.keys(body)).toEqual(['version'])
    const version = body.version as Json
    expect(Object.keys(version).sort()).toEqual(
      [
        'archiveSha256',
        'compressedBytes',
        'createdAt',
        'description',
        'manifest',
        'name',
        'packageDigest',
        'packageId',
        'releaseNotes',
        'versionId'
      ].sort()
    )
    expect(version).toMatchObject({
      name: 'demo-skill',
      description: 'demo-skill description',
      archiveSha256: sha256Hex(archive),
      compressedBytes: archive.length,
      releaseNotes: 'v1 notes'
    })
    expect((version.manifest as Json).bundleDigest).toBe(version.packageDigest)
    expect((version.manifest as Json).schemaVersion).toBe(1)

    const fetched = await api(`/v1/skill-packages/${version.packageId}`, { headers: auth(tokenA) })
    expect(fetched.status).toBe(200)
    const packageBody = (await fetched.json()) as Json
    expect(Object.keys(packageBody.package).sort()).toEqual(
      ['canManage', 'createdAt', 'description', 'id', 'management', 'name', 'versions'].sort()
    )
    expect(packageBody.package).toMatchObject({
      id: version.packageId,
      name: 'demo-skill',
      canManage: true,
      management: { shares: [] }
    })
    expect(packageBody.package.versions).toHaveLength(1)
    expect(packageBody.package.versions[0].versionId).toBe(version.versionId)

    const byName = await api('/v1/skill-packages/by-name/demo-skill', { headers: auth(tokenA) })
    expect(byName.status).toBe(200)
    expect(await byName.json()).toEqual({ package: { id: version.packageId } })

    const grant = await api(
      `/v1/skill-packages/${version.packageId}/versions/${version.versionId}/download-grants`,
      {
        method: 'POST',
        headers: { ...auth(tokenA), 'content-type': 'application/json' },
        body: JSON.stringify({ installTarget: 'local' })
      }
    )
    expect(grant.status).toBe(201)
    expect(grant.headers.get('cache-control')).toBe('no-store')
    const grantBody = (await grant.json()) as Json
    expect(Object.keys(grantBody).sort()).toEqual(['grant', 'version'])
    expect(Object.keys(grantBody.grant).sort()).toEqual(['expiresAt', 'url'])
    expect(grantBody.version.versionId).toBe(version.versionId)
    expect(Date.parse(grantBody.grant.expiresAt) - clock).toBeLessThanOrEqual(5 * 60_000)

    const download = await api(
      new URL(grantBody.grant.url as string).pathname +
        new URL(grantBody.grant.url as string).search,
      {}
    )
    expect(download.status).toBe(200)
    expect(download.headers.get('content-type')).toBe('application/vnd.orca.skill+tar+gzip')
    expect(download.headers.get('cache-control')).toBe('no-store')
    expect(Buffer.from(await download.arrayBuffer()).equals(archive)).toBe(true)
  })

  it('publishes the legacy manifest.json + skill/ layout too', async () => {
    const files = skillFiles([{ path: 'README.md', bytes: Buffer.from('# legacy\n', 'utf8') }])
    const archive = skillArchive({
      packageId: 'legacy-package',
      versionId: 'legacy-version',
      name: 'legacy-skill',
      description: 'legacy layout',
      files
    })
    const published = await publish(tokenA, archive)
    expect(published.response.status).toBe(201)
    const body = (await published.response.json()) as Json
    expect(body.version.packageId).toBe('legacy-package')
    expect(body.version.versionId).toBe('legacy-version')
    expect((body.version.manifest as Json).files).toHaveLength(2)
  })

  it('lists versions newest first with a stable tie-break', async () => {
    const packageId = randomUUID()
    const first = await publish(tokenA, archiveFor('ordered', packageId, randomUUID()))
    expect(first.response.status).toBe(201)
    const second = await publish(tokenA, archiveFor('ordered', packageId, randomUUID()))
    expect(second.response.status).toBe(201)
    const fetched = await api(`/v1/skill-packages/${packageId}`, { headers: auth(tokenA) })
    const versions = ((await fetched.json()) as Json).package.versions as Json[]
    expect(versions).toHaveLength(2)
    expect(versions[0]?.versionId).not.toBe(versions[1]?.versionId)
    expect((versions[0]?.createdAt as string) >= (versions[1]?.createdAt as string)).toBe(true)
  })

  it('answers 404 for another account on every owner route', async () => {
    const published = await publish(tokenA, archiveFor('private-skill'))
    const version = ((await published.response.json()) as Json).version as Json
    const shared = (await (await createShare(tokenA, version.packageId as string)).json()) as Json

    const reads = await Promise.all([
      api(`/v1/skill-packages/${version.packageId}`, { headers: auth(tokenB) }),
      api(`/v1/skill-packages/by-name/private-skill`, { headers: auth(tokenB) }),
      api(`/v1/skill-packages/${version.packageId}/versions/${version.versionId}/download-grants`, {
        method: 'POST',
        headers: { ...auth(tokenB), 'content-type': 'application/json' },
        body: '{}'
      }),
      api(`/v1/skill-shares/${shared.share.id}`, { method: 'DELETE', headers: auth(tokenB) }),
      api(`/v1/skill-packages/${version.packageId}`, { method: 'DELETE', headers: auth(tokenB) }),
      api(`/v1/skill-packages/uploads/${published.uploadId}/finalize`, {
        method: 'POST',
        headers: { ...auth(tokenB), 'content-type': 'application/json', 'idempotency-key': 'b-key' },
        body: JSON.stringify({ releaseNotes: '' })
      })
    ])
    expect(reads.map((response) => response.status)).toEqual([404, 404, 404, 404, 404, 404])
    const bodies = await Promise.all(reads.map((response) => response.json()))
    expect(bodies[0]).toEqual({ code: 'skill_package_not_found' })
    expect(bodies[2]).toEqual({ code: 'skill_package_not_found' })
    expect(bodies[3]).toEqual({ code: 'skill_share_not_found' })
    expect(bodies[4]).toEqual({ code: 'skill_package_not_found' })

    const shares = await api('/v1/skill-shares', { headers: auth(tokenB) })
    expect(await shares.json()).toEqual({ shares: [] })
  })

  it('answers 401 without a token', async () => {
    const response = await api('/v1/skill-packages/uploads', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': 'k' },
      body: JSON.stringify({ expectedArchiveSha256: 'a'.repeat(64), expectedCompressedBytes: 1 })
    })
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ code: 'invalid_token' })
  })

  it('treats a free name as a coded 404 and an invalid name as 400', async () => {
    const free = await api('/v1/skill-packages/by-name/never-used', { headers: auth(tokenA) })
    expect(free.status).toBe(404)
    expect(await free.json()).toEqual({ code: 'skill_package_name_free' })

    const invalid = await api('/v1/skill-packages/by-name/NOT_A_NAME', { headers: auth(tokenA) })
    expect(invalid.status).toBe(400)
    expect((await invalid.json()) as Json).toMatchObject({ code: 'invalid_request' })
  })

  it('shares anonymously: resolve, grant and download with no token', async () => {
    const archive = archiveFor('shared-skill')
    const published = await publish(tokenA, archive)
    const version = ((await published.response.json()) as Json).version as Json
    const created = (await (await createShare(tokenA, version.packageId as string)).json()) as Json
    expect(Object.keys(created.share).sort()).toEqual(['id', 'url'])
    expect(created.share.url).toBe(`${ISSUER}/skills/share/${created.share.id}`)

    const resolved = await shareVersion(created.share.id)
    expect(resolved.status).toBe(200)
    expect(resolved.headers.get('cache-control')).toBe('no-store')
    const resolvedBody = (await resolved.json()) as Json
    expect(Object.keys(resolvedBody)).toEqual(['share'])
    expect(resolvedBody.share.id).toBe(created.share.id)
    expect(resolvedBody.share.version.versionId).toBe(version.versionId)

    const granted = await shareGrant(created.share.id, { installTarget: 'remote' })
    expect(granted.status).toBe(201)
    expect(granted.headers.get('cache-control')).toBe('no-store')
    const grantBody = (await granted.json()) as Json
    const download = await api(new URL(grantBody.grant.url as string).pathname, {})
    expect(download.status).toBe(200)
    expect(Buffer.from(await download.arrayBuffer()).equals(archive)).toBe(true)

    const wrongVersion = await shareGrant(created.share.id, { versionId: 'not-in-this-package' })
    expect(wrongVersion.status).toBe(409)
    expect(await wrongVersion.json()).toEqual({ code: 'skill_grant_target_moved' })

    const listed = await api('/v1/skill-shares', { headers: auth(tokenA) })
    const listedBody = (await listed.json()) as Json
    expect(listedBody.shares).toHaveLength(1)
    expect(Object.keys(listedBody.shares[0]).sort()).toEqual(
      ['createdAt', 'description', 'id', 'name', 'packageId', 'url'].sort()
    )
    expect(listedBody.shares[0]).toMatchObject({
      id: created.share.id,
      packageId: version.packageId,
      name: 'shared-skill'
    })
  })

  it('revokes a share without erasing it and makes every anonymous view identical', async () => {
    const published = await publish(tokenA, archiveFor('revoked-skill'))
    const version = ((await published.response.json()) as Json).version as Json
    const share = ((await (await createShare(tokenA, version.packageId as string)).json()) as Json).share as Json

    const revoked = await api(`/v1/skill-shares/${share.id}`, {
      method: 'DELETE',
      headers: auth(tokenA)
    })
    expect(revoked.status).toBe(204)
    expect(await revoked.text()).toBe('')

    const unknown = await shareVersion(randomBytes(24).toString('base64url'))
    const afterRevoke = await shareVersion(share.id)
    expect(unknown.status).toBe(404)
    expect(afterRevoke.status).toBe(404)
    const unknownBody = await unknown.json()
    const revokedBody = await afterRevoke.json()
    expect(unknownBody).toEqual(revokedBody)
    expect(revokedBody).toEqual({ code: 'skill_share_not_found' })

    // The row survives so the audit trail does.
    const row = await db.query('SELECT revoked_at FROM skill_shares WHERE id = $1', [share.id])
    expect(row.rows[0]?.revoked_at).not.toBeNull()

    const secondRevoke = await api(`/v1/skill-shares/${share.id}`, {
      method: 'DELETE',
      headers: auth(tokenA)
    })
    expect(secondRevoke.status).toBe(404)

    const grantAfterRevoke = await shareGrant(share.id)
    expect(grantAfterRevoke.status).toBe(404)
    expect(await grantAfterRevoke.json()).toEqual({ code: 'skill_share_not_found' })
  })

  it('keeps an outstanding grant serving after delete and sweeps the blob after it expires', async () => {
    const archive = archiveFor('lifecycle-skill')
    const published = await publish(tokenA, archive)
    const version = ((await published.response.json()) as Json).version as Json
    const share = ((await (await createShare(tokenA, version.packageId as string)).json()) as Json).share as Json

    clock += 30_000
    const granted = (await (await shareGrant(share.id)).json()) as Json
    const grantPath = new URL(granted.grant.url as string).pathname
    const storageKey = (
      await db.query('SELECT storage_key FROM skill_package_versions WHERE id = $1', [
        version.versionId
      ])
    ).rows[0]?.storage_key as string
    const blobPath = join(root, ...storageKey.split('/'))
    expect((await readdir(join(root, 'blobs', storageKey.split('/')[1] as string))).length).toBe(1)

    const deleted = await api(`/v1/skill-packages/${version.packageId}`, {
      method: 'DELETE',
      headers: auth(tokenA)
    })
    expect(deleted.status).toBe(204)

    // Revoked and tombstoned, so nothing new resolves, but the minted grant still serves.
    expect((await shareVersion(share.id)).status).toBe(404)
    expect((await shareGrant(share.id)).status).toBe(404)
    expect((await api(`/v1/skill-packages/${version.packageId}`, { headers: auth(tokenA) })).status).toBe(404)

    const stillThere = await api(grantPath, {})
    expect(stillThere.status).toBe(200)
    expect(Buffer.from(await stillThere.arrayBuffer()).equals(archive)).toBe(true)

    // A sweep inside the grant lifetime keeps the bytes.
    await sweepSkillStorage(db, blobs, clock + 60_000)
    expect((await api(grantPath, {})).status).toBe(200)

    // Past the grant lifetime the blob is unreferenced and the same URL is a coded 404.
    clock += 6 * 60_000
    const swept = await sweepSkillStorage(db, blobs, clock)
    expect(swept.blobs).toBeGreaterThanOrEqual(1)
    const gone = await api(grantPath, {})
    expect(gone.status).toBe(404)
    expect(await gone.json()).toEqual({ code: 'skill_grant_not_found' })
    await expect(readdir(join(root, 'blobs', storageKey.split('/')[1] as string))).resolves.toEqual([])
  })

  it('never reuses a tombstoned package id and frees its quota', async () => {
    const packageId = randomUUID()
    const archive = archiveFor('quota-skill', packageId)
    const limited = buildApp({ quota: { maxPackagesPerAccount: 1, maxBytesPerAccount: archive.length + 4096 } })
    const publishLimited = async (bytes: Buffer) => {
      const minted = (await (await call(limited, '/v1/skill-packages/uploads', {
        method: 'POST',
        headers: {
          ...auth(tokenA),
          'content-type': 'application/json',
          'idempotency-key': randomBytes(12).toString('hex')
        },
        body: JSON.stringify({
          expectedArchiveSha256: sha256Hex(bytes),
          expectedCompressedBytes: bytes.length
        })
      })).json()) as Json
      const { body, contentType } = policyMultipart(minted.upload.policy.fields, bytes)
      await call(limited, minted.upload.policy.url as string, {
        method: 'POST',
        headers: { 'content-type': contentType },
        body
      })
      return call(limited, `/v1/skill-packages/uploads/${minted.upload.id}/finalize`, {
        method: 'POST',
        headers: {
          ...auth(tokenA),
          'content-type': 'application/json',
          'idempotency-key': minted.upload.id as string
        },
        body: JSON.stringify({ releaseNotes: '' })
      })
    }

    const first = await publishLimited(archive)
    expect(first.status).toBe(201)

    // A second package of the same size exceeds the byte quota.
    const otherArchive = archiveFor('quota-skill-two')
    const overQuota = await call(limited, '/v1/skill-packages/uploads', {
      method: 'POST',
      headers: {
        ...auth(tokenA),
        'content-type': 'application/json',
        'idempotency-key': randomBytes(12).toString('hex')
      },
      body: JSON.stringify({
        expectedArchiveSha256: sha256Hex(otherArchive),
        expectedCompressedBytes: otherArchive.length
      })
    })
    expect(overQuota.status).toBe(413)
    expect(await overQuota.json()).toEqual({ code: 'skill_package_storage_quota_exceeded' })

    const deleted = await call(limited, `/v1/skill-packages/${packageId}`, {
      method: 'DELETE',
      headers: auth(tokenA)
    })
    expect(deleted.status).toBe(204)

    // Deleting released both the package slot and its bytes.
    const second = await publishLimited(otherArchive)
    expect(second.status).toBe(201)

    // The tombstoned id is never reused, even by a different name and another version.
    const reused = await publish(tokenA, archiveFor('quota-skill', packageId, randomUUID()))
    expect(reused.response.status).toBe(409)
    const reusedBody = (await reused.response.json()) as Json
    expect(reusedBody.code).toBe('skill_package_id_conflict')
  })

  it('replays upload, finalize and share idempotency keys and refuses a changed request', async () => {
    const archive = archiveFor('idempotent-skill')
    const key = 'upload-key-1'
    const first = await mint(tokenA, archive, key)
    const firstBody = (await first.json()) as Json
    clock += 1_000
    const replay = await mint(tokenA, archive, key)
    expect(replay.status).toBe(201)
    const replayBody = (await replay.json()) as Json
    expect(replayBody.upload.id).toBe(firstBody.upload.id)
    expect(replayBody.upload.policy.url).not.toBe(firstBody.upload.policy.url)
    expect((await uploadToPolicy(replayBody.upload.policy, archive)).status).toBe(200)

    const conflict = await mint(tokenA, archiveFor('other-skill'), key)
    expect(conflict.status).toBe(409)
    expect(await conflict.json()).toEqual({ code: 'idempotency_conflict' })

    const finalized = await finalize(tokenA, firstBody.upload.id as string, 'notes', 'finalize-key')
    expect(finalized.status).toBe(201)
    const version = ((await finalized.json()) as Json).version as Json

    const lostResponse = await finalize(tokenA, firstBody.upload.id as string, 'notes', 'finalize-key')
    expect(lostResponse.status).toBe(201)
    expect(((await lostResponse.json()) as Json).version.versionId).toBe(version.versionId)
    const count = await db.query('SELECT count(*)::int AS n FROM skill_package_versions')
    expect(count.rows[0]?.n).toBe(1)

    const changed = await finalize(tokenA, firstBody.upload.id as string, 'different notes', 'finalize-key')
    expect(changed.status).toBe(409)
    expect(await changed.json()).toEqual({ code: 'idempotency_conflict' })

    const shareKey = 'share-key-1'
    const one = (await (await createShare(tokenA, version.packageId as string, shareKey)).json()) as Json
    const two = (await (await createShare(tokenA, version.packageId as string, shareKey)).json()) as Json
    expect(two.share.id).toBe(one.share.id)
  })

  it('returns the existing version when identical bytes are published again', async () => {
    const packageId = randomUUID()
    const archive = archiveFor('republished-skill', packageId)
    const first = await publish(tokenA, archive)
    const version = ((await first.response.json()) as Json).version as Json
    const second = await publish(tokenA, archiveFor('republished-skill', packageId, randomUUID()))
    // Same bytes never happen with a new versionId, so this is a different version.
    expect(second.response.status).toBe(201)

    const minted = (await (await mint(tokenA, archive)).json()) as Json
    await uploadToPolicy(minted.upload.policy, archive)
    const again = await finalize(tokenA, minted.upload.id as string, 'again')
    expect(again.status).toBe(201)
    const againBody = (await again.json()) as Json
    expect(againBody.version.versionId).toBe(version.versionId)
  })

  it('serialises two same-name publishes with different package ids', async () => {
    const one = archiveFor('raced-skill', randomUUID())
    const two = archiveFor('raced-skill', randomUUID())
    const mintedOne = (await (await mint(tokenA, one)).json()) as Json
    const mintedTwo = (await (await mint(tokenA, two)).json()) as Json
    await uploadToPolicy(mintedOne.upload.policy, one)
    await uploadToPolicy(mintedTwo.upload.policy, two)
    const results = await Promise.all([
      finalize(tokenA, mintedOne.upload.id as string, '', 'race-one'),
      finalize(tokenA, mintedTwo.upload.id as string, '', 'race-two')
    ])
    const statuses = results.map((response) => response.status).sort()
    expect(statuses).toEqual([201, 409])
    const bodies = (await Promise.all(results.map((response) => response.json()))) as Json[]
    expect(bodies.some((body) => body.code === 'skill_package_name_taken')).toBe(true)
    const live = await db.query(
      'SELECT count(*)::int AS n FROM skill_packages WHERE name = $1 AND deleted_at IS NULL',
      ['raced-skill']
    )
    expect(live.rows[0]?.n).toBe(1)
  })

  it('refuses a policy with a bad signature and a body that does not match it', async () => {
    const archive = archiveFor('policy-skill')
    const minted = (await (await mint(tokenA, archive)).json()) as Json
    const policy = minted.upload.policy as { url: string; fields: Record<string, string> }

    const tampered = await api(
      `/v1/skill-packages/uploads/${minted.upload.id}/archive?policy=${encodeURIComponent('bad.token')}`,
      { method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=x' }, body: 'x' }
    )
    expect(tampered.status).toBe(403)
    expect(await tampered.json()).toEqual({ code: 'skill_upload_policy_invalid' })

    const wrongBody = await uploadToPolicy(policy, archiveFor('policy-skill-other'))
    expect(wrongBody.status).toBeGreaterThanOrEqual(400)
    expect(((await wrongBody.json()) as Json).code).toBe('skill_package_compressed_size_limit')

    const failed = await finalize(tokenA, minted.upload.id as string, '')
    expect(failed.status).toBe(409)

    const missing = await api(
      `/v1/skill-packages/uploads/${randomUUID()}/archive?policy=x`,
      { method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=x' }, body: 'x' }
    )
    expect(missing.status).toBe(403)
  })

  it('refuses a hostile archive at finalize with a coded error and no version', async () => {
    const manifest = legacyManifest({
      packageId: 'hostile-package',
      versionId: 'hostile-version',
      name: 'hostile',
      files: [{ path: 'SKILL.md', bytes: Buffer.from('# demo\n') }]
    })
    const escape = gzip(
      Buffer.concat([
        rawTar([
          { path: 'manifest.json', bytes: Buffer.from(JSON.stringify(manifest), 'utf8') },
          { path: 'skill/../../escape', bytes: Buffer.from('escape') }
        ]),
        TAR_END
      ])
    )
    const symlink = gzip(
      Buffer.concat([
        rawTar([
          { path: 'manifest.json', bytes: Buffer.from(JSON.stringify(manifest), 'utf8') },
          { path: 'skill/SKILL.md', type: '2', bytes: Buffer.from('SKILL.md') }
        ]),
        TAR_END
      ])
    )
    const bomb = skillArchive({
      packageId: 'hostile-package',
      versionId: 'hostile-version',
      name: 'hostile',
      files: [{ path: 'SKILL.md', bytes: Buffer.from('# demo\n') }],
      mutate: (tar) => Buffer.concat([tar, Buffer.alloc(90 * 1024 * 1024)])
    })
    const noSkillMarkdown = skillArchive({
      packageId: 'hostile-package',
      versionId: 'hostile-version',
      name: 'hostile',
      files: [{ path: 'README.md', bytes: Buffer.from('# no\n') }]
    })

    const cases = [
      { archive: escape, status: 400, code: 'skill_package_archive_invalid' },
      { archive: symlink, status: 400, code: 'skill_package_archive_invalid' },
      { archive: bomb, status: 413, code: 'skill_package_expanded_size_limit' },
      { archive: noSkillMarkdown, status: 400, code: 'skill_package_archive_invalid' }
    ]
    for (const testCase of cases) {
      const published = await publish(tokenA, testCase.archive)
      expect(published.response.status).toBe(testCase.status)
      const body = (await published.response.json()) as Json
      expect(body.code).toBe(testCase.code)
    }

    const versions = await db.query('SELECT count(*)::int AS n FROM skill_package_versions')
    expect(versions.rows[0]?.n).toBe(0)
    const blobsLeft = await readdir(join(root, 'blobs')).catch(() => [])
    expect(blobsLeft).toEqual([])
    // Nothing escaped the storage root, and no hostile file name exists in it.
    const shallow = await readdir(root)
    expect(shallow.sort()).toEqual(['blobs', 'quarantine'])
    await expect(readdir(join(root, 'quarantine'))).resolves.toEqual([])
    const outside = await readdir(join(root, '..'))
    expect(outside).not.toContain('escape')
    expect(outside).not.toContain('etc')
  })

  it('answers a coded conflict when a manifest id does not match the package', async () => {
    const other = randomUUID()
    await publish(tokenA, archiveFor('named-skill', other))
    const mismatched = await publish(tokenA, archiveFor('named-skill', randomUUID(), randomUUID()))
    expect(mismatched.response.status).toBe(409)
    expect(((await mismatched.response.json()) as Json).code).toBe('skill_package_name_taken')
  })

  it('releases the quota and the quarantine file when finalize refuses an archive', async () => {
    const hostile = skillArchive({
      packageId: 'quota-hostile',
      versionId: 'quota-hostile-version',
      name: 'quota-hostile',
      files: [{ path: 'README.md', bytes: Buffer.from('# no skill\n') }]
    })
    const published = await publish(tokenA, hostile)
    expect(published.response.status).toBe(400)
    const upload = await db.query(
      'SELECT state, failure_code FROM skill_package_uploads WHERE id = $1',
      [published.uploadId]
    )
    expect(upload.rows[0]).toMatchObject({
      state: 'failed',
      failure_code: 'skill_package_archive_invalid'
    })
    await expect(readdir(join(root, 'quarantine'))).resolves.toEqual([])
  })

  it('keeps share ids and grant tokens out of request logs', async () => {
    const lines: string[] = []
    const capturing = createLogger('info', (line: string) => lines.push(line))
    const logged = createApp({
      version: 'test',
      db,
      expectedMigration: latestVersion(loadMigrations()),
      logger: capturing,
      skills: createSkillRoutes({
        db,
        logger: capturing,
        keys,
        issuer: ISSUER,
        blobs,
        quota: { maxPackagesPerAccount: 100, maxBytesPerAccount: 1024 * 1024 * 1024 },
        secrets: deriveSkillSecrets(material),
        now: () => clock
      })
    })
    const published = await publish(tokenA, archiveFor('logged-skill'))
    const version = ((await published.response.json()) as Json).version as Json
    const share = ((await (await createShare(tokenA, version.packageId as string)).json()) as Json).share as Json
    const granted = (await (await shareGrant(share.id)).json()) as Json
    const token = new URL(granted.grant.url as string).pathname.split('/').pop() as string

    const request = (path: string) => call(logged, path)
    await request(`/v1/skill-shares/${share.id}`)
    await request(`/v1/skill-grants/${token}`)
    await request('/skills/share/keep')

    const log = lines.join('\n')
    expect(lines.length).toBeGreaterThan(0)
    expect(log).not.toContain(share.id as string)
    expect(log).not.toContain(token)
    expect(log).not.toContain('127.0.0.1')
    expect(log).toContain('/v1/skill-shares/:id')
    expect(log).toContain('/v1/skill-grants/:id')
  })

  it('stores no raw address on the skill tables', async () => {
    const columns = await db.query(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name LIKE 'skill\\_%'`
    )
    const addressColumns = new Set(['ip', 'address', 'client_ip', 'remote_address', 'source_address'])
    const suspicious = columns.rows.filter((row) =>
      addressColumns.has(String(row.column_name).toLowerCase())
    )
    expect(suspicious).toEqual([])
  })

  it('makes every skill route a plain 404 while SKILL_SHARING_ENABLED is off', async () => {
    const disabled = createApp({
      version: 'test',
      db,
      expectedMigration: latestVersion(loadMigrations()),
      logger: silent
    })
    for (const path of [
      '/v1/skill-packages/uploads',
      '/v1/skill-packages/by-name/demo',
      '/v1/skill-shares',
      `/v1/skill-shares/${randomBytes(12).toString('base64url')}`,
      '/v1/skill-grants/anything'
    ]) {
      const response = await call(disabled, path)
      expect(response.status).toBe(404)
      expect(await response.json()).toEqual({ error: 'not_found' })
    }
  })

  it('accepts a bundle whose skills both contain SKILL.md', async () => {
    const archive = bundleArchive({
      packageId: randomUUID(),
      versionId: randomUUID(),
      bundleName: 'two-skills',
      skills: [
        { id: 'one', name: 'alpha', files: skillFiles() },
        { id: 'two', name: 'beta', files: skillFiles() }
      ]
    })
    const published = await publish(tokenA, archive)
    expect(published.response.status).toBe(201)
    const version = ((await published.response.json()) as Json).version as Json
    expect((version.manifest as Json).skills).toHaveLength(2)
  })

  it('reports the compressed-size code when the policy body is over the declared size', async () => {
    const archive = archiveFor('oversize-skill')
    const minted = (await (await mint(tokenA, archive)).json()) as Json
    const oversized = Buffer.concat([archive, Buffer.alloc(4096, 1)])
    const response = await uploadToPolicy(minted.upload.policy, oversized)
    expect(response.status).toBe(413)
    expect(((await response.json()) as Json).code).toBe('skill_package_compressed_size_limit')
  })

  it('burns a policy after one post and refuses a malformed multipart', async () => {
    const archive = archiveFor('single-use-skill')
    const minted = (await (await mint(tokenA, archive)).json()) as Json
    expect((await uploadToPolicy(minted.upload.policy, archive)).status).toBe(200)

    const second = await uploadToPolicy(minted.upload.policy, archive)
    expect(second.status).toBe(409)
    expect(((await second.json()) as Json).code).toBe('skill_upload_already_received')

    expect((await finalize(tokenA, minted.upload.id as string, '')).status).toBe(201)
    const afterFinalize = await uploadToPolicy(minted.upload.policy, archive)
    expect(afterFinalize.status).toBe(409)
    expect(((await afterFinalize.json()) as Json).code).toBe('skill_upload_not_pending')

    const other = (await (await mint(tokenA, archiveFor('malformed-skill'))).json()) as Json
    const malformed = await api(other.upload.policy.url as string, {
      method: 'POST',
      headers: { 'content-type': 'multipart/form-data; boundary=x' },
      body: '--x--\r\n'
    })
    expect(malformed.status).toBe(400)
    expect(((await malformed.json()) as Json).code).toBe('invalid_request')
  })

  it('refuses finalize before the bytes arrived and after the policy expired', async () => {
    const archive = archiveFor('incomplete-skill')
    const minted = (await (await mint(tokenA, archive)).json()) as Json
    const incomplete = await finalize(tokenA, minted.upload.id as string, '')
    expect(incomplete.status).toBe(409)
    expect(await incomplete.json()).toEqual({ code: 'skill_upload_incomplete' })

    clock += 16 * 60_000
    tokenA = await sessionToken(accountA)
    const expired = await finalize(tokenA, minted.upload.id as string, '')
    expect(expired.status).toBe(404)
    expect(await expired.json()).toEqual({ code: 'skill_upload_not_found' })

    const swept = await sweepSkillStorage(db, blobs, clock)
    expect(swept.uploads).toBe(1)
    const row = await db.query('SELECT state FROM skill_package_uploads WHERE id = $1', [
      minted.upload.id
    ])
    expect(row.rows[0]?.state).toBe('expired')
  })
})
