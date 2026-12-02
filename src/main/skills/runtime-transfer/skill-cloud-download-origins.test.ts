import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { downloadSkillPackageGrant } from '../package-download/skill-package-download'

const KAIRO_ORIGIN = 'https://skills.kairo.example.test'

afterEach(() => {
  globalThis.__KAIRO_CLOUD_BUILD__ = undefined
  vi.resetModules()
})

describe('skill package download origins', () => {
  it('allows the configured Kairo origin and rejects another host', async () => {
    globalThis.__KAIRO_CLOUD_BUILD__ = { configured: true, apiUrl: KAIRO_ORIGIN }
    vi.resetModules()
    const { skillPackageDownloadOrigins } = await import('./skill-client-mediated-transfer')
    const allowedOrigins = skillPackageDownloadOrigins(false, true)

    expect(allowedOrigins).toContain(KAIRO_ORIGIN)
    expect(allowedOrigins).not.toContain('https://attacker.test')

    const fetcher = vi.fn()
    await expect(
      downloadSkillPackageGrant({
        url: 'https://attacker.test/package.tar.gz',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        expectedArchiveSha256: 'a'.repeat(64),
        expectedCompressedBytes: 1,
        temporaryRoot: join(tmpdir(), 'kairo-skill-origin-test'),
        allowedOrigins,
        requireHttps: true,
        fetcher
      })
    ).rejects.toThrow('skill-download-origin-rejected')
    expect(fetcher).not.toHaveBeenCalled()
  })
})
