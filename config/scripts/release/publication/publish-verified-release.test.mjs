import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { hashReleaseAssets } from './release-asset-inventory.mjs'
import { verifyReleaseAssets } from './release-asset-identity.mjs'
import {
  assertLiveInventory,
  isOlderRelease,
  latestPublishedTag,
  missingReleaseAssets,
  publishVerifiedRelease,
  requiredLinuxAssetNames
} from './publish-verified-release.mjs'

const tag = 'v0.1.1'
const version = '0.1.1'
const directories = []

async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'kairo-publish-'))
  directories.push(directory)
  const contents = new Map()
  for (const [index, name] of requiredLinuxAssetNames(tag).entries()) {
    if (!name.endsWith('.yml') && name !== 'SHA256SUMS') {
      contents.set(name, `asset-${index}-${'x'.repeat(index)}\n`)
    }
  }
  const describe = (name) => {
    const bytes = contents.get(name)
    return {
      url: name,
      size: Buffer.byteLength(bytes),
      sha512: createHash('sha512').update(bytes).digest('base64')
    }
  }
  contents.set(
    'latest-linux.yml',
    JSON.stringify({
      version,
      files: [describe('kairo-linux.AppImage'), describe(`kairo_${version}_amd64.deb`)]
    })
  )
  contents.set(
    'latest-linux-arm64.yml',
    JSON.stringify({
      version,
      files: [describe('kairo-linux-arm64.AppImage'), describe(`kairo_${version}_arm64.deb`)]
    })
  )
  for (const [name, content] of contents) {
    writeFileSync(join(directory, name), content)
  }
  const sums = [...contents.entries()]
    .map(([name, content]) => `${createHash('sha256').update(content).digest('hex')}  ${name}`)
    .join('\n')
  writeFileSync(join(directory, 'SHA256SUMS'), `${sums}\n`)
  const identity = await hashReleaseAssets({ directory, tag })
  await verifyReleaseAssets({ directory, tag })
  return { directory, identity }
}

function release(identity, overrides = {}) {
  return {
    id: 42,
    tag_name: tag,
    draft: true,
    prerelease: false,
    assets: identity.assets.map((asset, index) => ({
      id: 100 + index,
      name: asset.name,
      size: asset.size,
      state: 'uploaded',
      digest: `sha256:${asset.sha256}`
    })),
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

function options(fetchImpl, directory, overrides = {}) {
  return {
    repo: 'Studio-Saelix/kairo',
    tag,
    releaseSha: 'release-sha',
    releaseId: 42,
    assetDir: directory,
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

it('has no yaml dependency and never uses the tag endpoint that hides drafts', () => {
  expect(
    readFileSync('config/scripts/release/publication/publish-verified-release.mjs', 'utf8')
  ).not.toContain("from 'yaml'")
  expect(readFileSync('config/scripts/release/verify-linux-artifacts.mjs', 'utf8')).not.toContain(
    '/releases/tags/'
  )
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

it('rejects an added or missing live asset and a changed digest', async () => {
  const { identity } = await fixture()
  const withExtra = release(identity, {
    assets: [
      ...release(identity).assets,
      { id: 999, name: 'extra.txt', size: 1, state: 'uploaded' }
    ]
  })
  expect(() => assertLiveInventory(withExtra, identity)).toThrow(/added \[extra.txt\]/)

  const missing = release(identity, {
    assets: release(identity).assets.slice(1)
  })
  expect(() => assertLiveInventory(missing, identity)).toThrow(/missing \[/)

  const changed = release(identity)
  changed.assets[0] = { ...changed.assets[0], digest: `sha256:${'0'.repeat(64)}` }
  expect(() => assertLiveInventory(changed, identity)).toThrow(/digest does not match/)
})

it('publishes a complete verified draft through the live inventory check', async () => {
  const { directory, identity } = await fixture()
  const { fetchImpl, calls } = fakeFetch([release(identity)])
  const result = await publishVerifiedRelease(options(fetchImpl, directory))

  expect(result).toMatchObject({ published: true, alreadyPublished: false })
  const patch = calls.find((call) => call.options.method === 'PATCH')
  expect(patch?.url).toContain('/releases/42')
  expect(JSON.parse(patch.options.body)).toEqual({
    draft: false,
    prerelease: false,
    make_latest: 'true'
  })
})

it('re-hashes the downloaded bytes and refuses a changed asset on retry', async () => {
  const { directory, identity } = await fixture()
  const { fetchImpl, calls } = fakeFetch([release(identity)])
  writeFileSync(join(directory, 'kairo-linux.AppImage'), 'replaced after verification\n')
  await expect(publishVerifiedRelease(options(fetchImpl, directory))).rejects.toThrow(
    /digest does not match|changed after verification/
  )
  expect(calls.some((call) => call.options.method === 'PATCH')).toBe(false)
})

it('refuses a release whose id changed after verification', async () => {
  const { directory, identity } = await fixture()
  const { fetchImpl } = fakeFetch([release(identity, { id: 43 })])
  await expect(publishVerifiedRelease(options(fetchImpl, directory))).rejects.toThrow(/verified id/)
})

it('never moves the latest pointer backwards for an older tag', async () => {
  const { directory, identity } = await fixture()
  const newer = { id: 50, tag_name: 'v0.2.0', draft: false, prerelease: false, assets: [] }
  const oldest = { id: 51, tag_name: 'v0.1.0', draft: false, prerelease: false, assets: [] }
  const { fetchImpl, calls } = fakeFetch([release(identity), newer, oldest])
  await publishVerifiedRelease(options(fetchImpl, directory))
  const patch = calls.find((call) => call.options.method === 'PATCH')
  expect(JSON.parse(patch.options.body).make_latest).toBe('false')
  expect(latestPublishedTag([release(identity), newer, oldest], tag)).toBe('v0.2.0')
  expect(isOlderRelease(tag, 'v0.2.0')).toBe(true)
})

it('keeps the latest pointer when this tag is newest', async () => {
  const { directory, identity } = await fixture()
  const older = { id: 50, tag_name: 'v0.1.0', draft: false, prerelease: false, assets: [] }
  const { fetchImpl, calls } = fakeFetch([release(identity), older])
  await publishVerifiedRelease(options(fetchImpl, directory))
  const patch = calls.find((call) => call.options.method === 'PATCH')
  expect(JSON.parse(patch.options.body).make_latest).toBe('true')
})

it('leaves an already published release untouched', async () => {
  const { directory, identity } = await fixture()
  const { fetchImpl, calls } = fakeFetch([release(identity, { draft: false })])
  const result = await publishVerifiedRelease(options(fetchImpl, directory))
  expect(result).toMatchObject({ published: false, alreadyPublished: true })
  expect(calls.some((call) => call.options.method === 'PATCH')).toBe(false)
})
