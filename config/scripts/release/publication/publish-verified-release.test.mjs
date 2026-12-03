import { expect, it, vi } from 'vitest'
import {
  missingReleaseAssets,
  publishVerifiedRelease,
  requiredLinuxAssetNames
} from './publish-verified-release.mjs'

const tag = 'v0.1.1'

function release(overrides = {}) {
  return {
    id: 42,
    tag_name: tag,
    draft: true,
    assets: requiredLinuxAssetNames(tag).map((name) => ({
      name,
      state: 'uploaded',
      size: 10
    })),
    ...overrides
  }
}

function fakeFetch(releases, onPatch = () => release({ draft: false })) {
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

it('lists every Linux asset the release job must upload before publication', () => {
  expect(requiredLinuxAssetNames(tag)).toEqual(
    expect.arrayContaining([
      'kairo-linux.AppImage',
      'kairo-linux.AppImage.sig',
      'kairo-linux-arm64.AppImage',
      'kairo-linux-arm64.AppImage.sig',
      'kairo_0.1.1_amd64.deb',
      'kairo_0.1.1_amd64.deb.sig',
      'kairo_0.1.1_arm64.deb',
      'kairo_0.1.1_arm64.deb.sig',
      'latest-linux.yml',
      'latest-linux-arm64.yml',
      'SHA256SUMS'
    ])
  )
})

it('reports incomplete or empty assets', () => {
  const incomplete = release({
    assets: release().assets.filter((asset) => asset.name !== 'SHA256SUMS')
  })
  expect(missingReleaseAssets(incomplete, tag)).toContain('SHA256SUMS')

  const empty = release()
  empty.assets[0] = { ...empty.assets[0], size: 0 }
  expect(missingReleaseAssets(empty, tag)).toContain(empty.assets[0].name)
})

it('publishes a complete verified draft and nothing else', async () => {
  const { fetchImpl, calls } = fakeFetch([release()])
  const result = await publishVerifiedRelease({
    repo: 'Studio-Saelix/kairo',
    tag,
    token: 'token',
    fetchImpl,
    log: () => {}
  })

  expect(result).toMatchObject({ published: true, alreadyPublished: false })
  const patch = calls.find((call) => call.options.method === 'PATCH')
  expect(patch?.url).toContain('/releases/42')
  expect(JSON.parse(patch.options.body)).toEqual({
    draft: false,
    prerelease: false,
    make_latest: 'true'
  })
})

it('leaves an already published release untouched', async () => {
  const { fetchImpl, calls } = fakeFetch([release({ draft: false })])
  const result = await publishVerifiedRelease({
    repo: 'Studio-Saelix/kairo',
    tag,
    token: 'token',
    fetchImpl,
    log: () => {}
  })

  expect(result).toMatchObject({ published: false, alreadyPublished: true })
  expect(calls.some((call) => call.options.method === 'PATCH')).toBe(false)
})

it('refuses to publish a draft with missing assets', async () => {
  const { fetchImpl, calls } = fakeFetch([
    release({ assets: release().assets.filter((asset) => asset.name !== 'kairo-linux.AppImage') })
  ])

  await expect(
    publishVerifiedRelease({
      repo: 'Studio-Saelix/kairo',
      tag,
      token: 'token',
      fetchImpl,
      log: () => {}
    })
  ).rejects.toThrow(/missing required assets/)
  expect(calls.some((call) => call.options.method === 'PATCH')).toBe(false)
})

it('refuses an ambiguous tag instead of guessing which release to publish', async () => {
  const { fetchImpl } = fakeFetch([release(), release({ id: 43 })])
  await expect(
    publishVerifiedRelease({
      repo: 'Studio-Saelix/kairo',
      tag,
      token: 'token',
      fetchImpl,
      log: () => {}
    })
  ).rejects.toThrow(/matched more than one/)
})
