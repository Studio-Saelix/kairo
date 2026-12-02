import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const KAIRO_ORIGIN = 'https://skills.kairo.example.test'
const roots: string[] = []

afterEach(async () => {
  globalThis.__KAIRO_CLOUD_BUILD__ = undefined
  vi.restoreAllMocks()
  vi.resetModules()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('skill cloud gate', () => {
  it('opens once a Kairo Cloud origin is configured', async () => {
    globalThis.__KAIRO_CLOUD_BUILD__ = { configured: true, apiUrl: KAIRO_ORIGIN }
    vi.resetModules()
    const { skillCloudRequest } = await import('./skill-cloud-request')
    const fetcher = vi.fn(
      async (_input: RequestInfo | URL) =>
        new Response(JSON.stringify({ shares: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
    )

    await expect(
      skillCloudRequest({ authToken: 'token', path: '/v1/skill-shares', fetcher })
    ).resolves.toEqual({ shares: [] })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(String(fetcher.mock.calls[0][0])).toBe(`${KAIRO_ORIGIN}/v1/skill-shares`)
  })

  it('uploads the archive once a Kairo Cloud origin is configured', async () => {
    globalThis.__KAIRO_CLOUD_BUILD__ = { configured: true, apiUrl: KAIRO_ORIGIN }
    vi.resetModules()
    const { uploadSkillPackageToSignedPolicy } = await import('./skill-cloud-direct-upload')
    const root = await mkdtemp(join(tmpdir(), 'kairo-skill-upload-gate-'))
    roots.push(root)
    const archivePath = join(root, 'package.tar.gz')
    await writeFile(archivePath, 'archive')
    const fetcher = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(null, { status: 204 })
    )

    await expect(
      uploadSkillPackageToSignedPolicy({
        policy: { url: 'https://bucket.example.test/upload', fields: {} },
        archivePath,
        expectedBytes: 7,
        fetcher
      })
    ).resolves.toBeUndefined()
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})
