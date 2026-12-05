import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  getKairoReleaseDownloadUrl,
  KAIRO_RELEASES_API_BASE,
  KAIRO_RELEASES_ATOM_FEED_URL,
  KAIRO_RELEASES_DOWNLOAD_BASE,
  KAIRO_RELEASES_LATEST_DOWNLOAD_BASE,
  KAIRO_RELEASES_LATEST_URL,
  KAIRO_RELEASES_REPOSITORY,
  KAIRO_RELEASES_URL
} from './kairo-releases'

const UPDATER_DIRECTORIES = [join(__dirname, '../../main/updater'), join(__dirname, '../updater')]

const FEED_CONSUMERS = [
  join(__dirname, '../../main/updater/releases/updater-release-readiness.ts'),
  join(__dirname, '../../main/updater/releases/updater-release-feed-fetch.ts'),
  join(__dirname, '../../main/updater/lifecycle/updater-setup.ts')
]

type UpdaterSource = { path: string; text: string }

function readUpdaterSources(): UpdaterSource[] {
  const sources: UpdaterSource[] = []
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) {
        visit(path)
      } else if (
        entry.isFile() &&
        path.endsWith('.ts') &&
        // Production only: test files legitimately name upstream hosts as negative fixtures.
        !path.endsWith('.test.ts')
      ) {
        sources.push({ path, text: readFileSync(path, 'utf8') })
      }
    }
  }
  for (const directory of UPDATER_DIRECTORIES) {
    visit(directory)
  }
  return sources
}

describe('Kairo release endpoints', () => {
  it('resolves every release URL to the Kairo repository', () => {
    expect(KAIRO_RELEASES_REPOSITORY).toBe('Studio-Saelix/kairo')
    expect(KAIRO_RELEASES_URL).toBe('https://github.com/Studio-Saelix/kairo')
    expect(KAIRO_RELEASES_API_BASE).toBe('https://api.github.com/repos/Studio-Saelix/kairo')
    expect(KAIRO_RELEASES_ATOM_FEED_URL).toBe(
      'https://github.com/Studio-Saelix/kairo/releases.atom'
    )
    expect(KAIRO_RELEASES_LATEST_URL).toBe('https://github.com/Studio-Saelix/kairo/releases/latest')
    expect(KAIRO_RELEASES_LATEST_DOWNLOAD_BASE).toBe(
      'https://github.com/Studio-Saelix/kairo/releases/latest/download'
    )
    expect(KAIRO_RELEASES_DOWNLOAD_BASE).toBe(
      'https://github.com/Studio-Saelix/kairo/releases/download'
    )
    expect(getKairoReleaseDownloadUrl('v1.4.214')).toBe(
      'https://github.com/Studio-Saelix/kairo/releases/download/v1.4.214'
    )
  })

  it('keeps upstream release coordinates out of production updater sources', () => {
    // Test fixtures may reference the upstream repository to prove it is refused; production
    // sources must never name it, so a copy-pasted upstream endpoint fails this guard.
    const sources = readUpdaterSources()
    expect(sources.length).toBeGreaterThan(0)
    for (const { path, text } of sources) {
      expect(text, path).not.toContain('stablyai')
    }
  })

  it('routes every update feed consumer through the shared module', () => {
    for (const path of FEED_CONSUMERS) {
      const text = readFileSync(path, 'utf8')
      expect(text, path).toContain('shared/releases/kairo-releases')
      expect(text, path).not.toContain('https://github.com/')
    }
  })
})
