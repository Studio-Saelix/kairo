import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { verifyReleaseAssets } from './release-asset-identity.mjs'
import {
  isOlderRelease,
  latestPublishedTag,
  missingReleaseAssets,
  publishVerifiedRelease,
  requiredLinuxAssetNames
} from './publish-verified-release.mjs'

const tag = 'v0.1.1'
const version = '0.1.1'
const directories = []

function manifest(arch, files) {
  return `${JSON.stringify(
    {
      version,
      files: files.map(([name, size, sha512]) => ({
        url: name,
        size,
        sha512
      }))
    },
    null,
    2
  )}\n`
}

async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'kairo-publish-'))
  directories.push(directory)
  const names = requiredLinuxAssetNames(tag).filter((name) => name !== 'SHA256SUMS')
  const contents = new Map()
  for (const [index, name] of names.entries()) {
    if (name.endsWith('.yml')) {
      continue
    }
    contents.set(name, `asset-${index}-${'x'.repeat(index)}\n`)
  }
  const x64 = ['kairo-linux.AppImage', `kairo_${version}_amd64.deb`]
  const arm64 = ['kairo-linux-arm64.AppImage', `kairo_${version}_arm64.deb`]
  const describe = (name) => {
    const bytes = contents.get(name)
    return [name, Buffer.byteLength(bytes), createHash('sha512').update(bytes).digest('base64')]
  }
  contents.set('latest-linux.yml', manifest('x64', x64.map(describe)))
  contents.set('latest-linux-arm64.yml', manifest('arm64', arm64.map(describe)))
  for (const [name, content] of contents) {
    writeFileSync(join(directory, name), content)
  }
  const sums = [...contents.entries()]
    .map(([name, content]) => `${createHash('sha256').update(content).digest('hex')}  ${name}`)
    .join('\n')
  writeFileSync(join(directory, 'SHA256SUMS'), `${sums}\n`)
  const identity = await verifyReleaseAssets({ directory, tag })
  return { directory, identity, contents }
}

function releaseAssets(identity) {
  return identity.assets.map((asset, index) => ({
    id: 100 + index,
    name: asset.name,
    size: asset.size,
    state: 'uploaded',
    updated_at: '2026-12-02T00:00:00Z',
    digest: `sha256:${asset.sha256}`
  }))
}

function release(identity, overrides = {}) {
  return {
    id: 42,
    tag_name: tag,
    draft: true,
    assets: releaseAssets(identity),
    ...overrides
  }
}

function verification(identity, overrides = {}) {
  return {
    schemaVersion: 1,
    tag,
    releaseSha: 'release-sha',
    releaseId: 42,
    releaseAssets: releaseAssets(identity),
    assets: identity.assets,
    ...overrides
  }
}

function fakeFetch(releases, onPatch = () => ({ id: 42, tag_name: tag, draft: false })) {
  const calls = []
  const fetchImpl = vi.fn(async (url, options = {}) => {
    calls.push({ url, options })
    if (options.method === 'PATCH') {
      return new Response(JSON.stringify(onPatch()), { status: 200 })
    }
    return new Response(JSON.stringify(releases), { status: 200 })
  })
  return { fetchImpl, calls }
}

function options(fetchImpl, identity, overrides = {}) {
  return {
    repo: 'Studio-Saelix/kairo',
    tag,
    releaseSha: 'release-sha',
    verification: verification(identity),
    assetDir: overrides.assetDir,
    token: 'token',
    fetchImpl,
    log: () => {},
    ...overrides
  }
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

it('lists every Linux asset the release job must upload before publication', () => {
  expect(requiredLinuxAssetNames(tag)).toEqual(
    expect.arrayContaining([
      'kairo-linux.AppImage',
      'kairo-linux.AppImage.sig',
      'kairo-linux-arm64.AppImage',
      'kairo-linux-arm64.AppImage.sig',
      `kairo_${version}_amd64.deb`,
      `kairo_${version}_amd64.deb.sig`,
      `kairo_${version}_arm64.deb`,
      `kairo_${version}_arm64.deb.sig`,
      'latest-linux.yml',
      'latest-linux-arm64.yml',
      'SHA256SUMS'
    ])
  )
})

it('reports incomplete or empty assets', async () => {
  const { identity } = await fixture()
  const incomplete = release(identity, {
    assets: release(identity).assets.filter((asset) => asset.name !== 'SHA256SUMS')
  })
  expect(missingReleaseAssets(incomplete, tag)).toContain('SHA256SUMS')

  const empty = release(identity)
  empty.assets[0] = { ...empty.assets[0], size: 0 }
  expect(missingReleaseAssets(empty, tag)).toContain(empty.assets[0].name)
})

it('publishes a verified draft with the exact verified asset identity', async () => {
  const { directory, identity } = await fixture()
  const { fetchImpl, calls } = fakeFetch([release(identity)])
  const result = await publishVerifiedRelease(options(fetchImpl, identity, { assetDir: directory }))

  expect(result).toMatchObject({ published: true, alreadyPublished: false })
  const patch = calls.find((call) => call.options.method === 'PATCH')
  expect(patch?.url).toContain('/releases/42')
  expect(JSON.parse(patch.options.body)).toEqual({
    draft: false,
    prerelease: false,
    make_latest: 'true'
  })
})

it('re-verifies the bytes and refuses a changed asset on a publish retry', async () => {
  const { directory, identity } = await fixture()
  writeFileSync(join(directory, 'kairo-linux.AppImage'), 'replaced after verification\n')
  const { fetchImpl, calls } = fakeFetch([release(identity)])

  await expect(
    publishVerifiedRelease(options(fetchImpl, identity, { assetDir: directory }))
  ).rejects.toThrow(/does not match the verification record|SHA256SUMS|manifest/)
  expect(calls.some((call) => call.options.method === 'PATCH')).toBe(false)
})

it('refuses a release whose id or asset metadata changed after verification', async () => {
  const { identity } = await fixture()
  const wrongId = fakeFetch([release(identity, { id: 43 })])
  await expect(publishVerifiedRelease(options(wrongId.fetchImpl, identity))).rejects.toThrow(
    /verified id/
  )

  const wrongAsset = release(identity)
  wrongAsset.assets[0] = { ...wrongAsset.assets[0], id: 999 }
  const changed = fakeFetch([wrongAsset])
  await expect(publishVerifiedRelease(options(changed.fetchImpl, identity))).rejects.toThrow(
    /different id/
  )
})

it('never moves the latest pointer backwards for an older tag', async () => {
  const { identity } = await fixture()
  const newer = { id: 50, tag_name: 'v0.2.0', draft: false, prerelease: false, assets: [] }
  const oldest = { id: 51, tag_name: 'v0.1.0', draft: false, prerelease: false, assets: [] }
  const { fetchImpl, calls } = fakeFetch([release(identity), newer, oldest])
  await publishVerifiedRelease(options(fetchImpl, identity))
  const patch = calls.find((call) => call.options.method === 'PATCH')
  expect(JSON.parse(patch.options.body).make_latest).toBe('false')
  expect(latestPublishedTag([release(identity), newer, oldest], tag)).toBe('v0.2.0')
  expect(isOlderRelease(tag, 'v0.2.0')).toBe(true)
})

it('keeps the latest pointer when this tag is newest', async () => {
  const { identity } = await fixture()
  const older = { id: 50, tag_name: 'v0.1.0', draft: false, prerelease: false, assets: [] }
  const { fetchImpl, calls } = fakeFetch([release(identity), older])
  await publishVerifiedRelease(options(fetchImpl, identity))
  const patch = calls.find((call) => call.options.method === 'PATCH')
  expect(JSON.parse(patch.options.body).make_latest).toBe('true')
})

it('refuses to publish a draft with missing required assets', async () => {
  const { identity } = await fixture()
  const incomplete = release(identity, {
    assets: release(identity).assets.filter((asset) => asset.name !== 'kairo-linux.AppImage')
  })
  const { fetchImpl, calls } = fakeFetch([incomplete])
  await expect(publishVerifiedRelease(options(fetchImpl, identity))).rejects.toThrow(
    /missing required assets/
  )
  expect(calls.some((call) => call.options.method === 'PATCH')).toBe(false)
})

it('leaves an already published release untouched without re-verifying bytes', async () => {
  const { identity } = await fixture()
  const { fetchImpl, calls } = fakeFetch([release(identity, { draft: false })])
  const result = await publishVerifiedRelease(options(fetchImpl, identity))
  expect(result).toMatchObject({ published: false, alreadyPublished: true })
  expect(calls.some((call) => call.options.method === 'PATCH')).toBe(false)
})
