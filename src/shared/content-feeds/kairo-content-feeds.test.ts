import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  KAIRO_AGENT_MODEL_REQUIREMENTS_FEED_URL,
  KAIRO_CHANGELOG_FEED_URL,
  KAIRO_NUDGE_FEED_SIGNATURE_URL,
  KAIRO_NUDGE_FEED_URL,
  isKairoContentFeedUrl,
  isKairoReleaseNotesUrl
} from './kairo-content-feeds'

const REPO_ROOT = join(__dirname, '../../..')
const FEED_FILES = [
  join(REPO_ROOT, 'src/shared/content-feeds/changelog.json'),
  join(REPO_ROOT, 'src/shared/content-feeds/nudge.json')
]
const FEED_CONSUMER_DIRECTORIES = [
  join(REPO_ROOT, 'src/main/content-feeds'),
  join(REPO_ROOT, 'src/main/updater/releases'),
  join(REPO_ROOT, 'src/main/updater/nudges')
]
const FEED_CONSUMER_FILES = [
  join(REPO_ROOT, 'src/main/agent-cli-update/agent-cli-model-requirements.ts')
]

function feedConsumerSources(): string[] {
  const sources: string[] = []
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) {
        visit(path)
      } else if (entry.isFile() && path.endsWith('.ts') && !path.endsWith('.test.ts')) {
        sources.push(path)
      }
    }
  }
  for (const directory of FEED_CONSUMER_DIRECTORIES) {
    visit(directory)
  }
  return [...sources, ...FEED_CONSUMER_FILES]
}

describe('Kairo content feed guard', () => {
  it('serves every feed from this repository on GitHub', () => {
    for (const url of [
      KAIRO_CHANGELOG_FEED_URL,
      KAIRO_NUDGE_FEED_URL,
      KAIRO_NUDGE_FEED_SIGNATURE_URL,
      KAIRO_AGENT_MODEL_REQUIREMENTS_FEED_URL
    ]) {
      expect(isKairoContentFeedUrl(url), url).toBe(true)
    }
  })

  it('refuses upstream and lookalike hosts', () => {
    for (const url of [
      'https://orca.dev/changelog',
      'https://www.onorca.dev/privacy',
      'https://raw.githubusercontent.com/stablyai/orca/main/changelog.json',
      'https://raw.githubusercontent.com/Studio-Saelix/kairo-evil/main/changelog.json',
      'https://github.com/Studio-Saelix/kairo-evil/releases/tag/v1.0.0',
      'http://raw.githubusercontent.com/Studio-Saelix/kairo/main/changelog.json',
      'https://user:pass@raw.githubusercontent.com/Studio-Saelix/kairo/main/changelog.json',
      'not a url'
    ]) {
      expect(isKairoContentFeedUrl(url), url).toBe(false)
    }
  })

  it('accepts only this repository release-tag page for the entry version', () => {
    expect(
      isKairoReleaseNotesUrl('https://github.com/Studio-Saelix/kairo/releases/tag/v1.1.0', '1.1.0')
    ).toBe(true)
    expect(
      isKairoReleaseNotesUrl('https://github.com/Studio-Saelix/kairo/releases/tag/1.1.0', '1.1.0')
    ).toBe(true)
    expect(
      isKairoReleaseNotesUrl(
        'https://github.com/Studio-Saelix/kairo/releases/download/v1.1.0/app.exe',
        '1.1.0'
      )
    ).toBe(false)
    expect(
      isKairoReleaseNotesUrl('https://github.com/Studio-Saelix/kairo/releases/tag/v1.1.1', '1.1.0')
    ).toBe(false)
    expect(isKairoReleaseNotesUrl('https://orca.dev/releases/tag/v1.1.0', '1.1.0')).toBe(false)
  })

  it('keeps a tracked publisher file for every feed endpoint that is enabled', () => {
    for (const path of FEED_FILES) {
      expect(existsSync(path), path).toBe(true)
    }
    const modelFile = join(REPO_ROOT, 'src/main/agent-cli-update/agent-cli-model-requirements.json')
    expect(existsSync(modelFile), modelFile).toBe(true)
  })

  it('keeps upstream content hosts out of the production feed consumers', () => {
    const sources = feedConsumerSources()
    expect(sources.length).toBeGreaterThan(0)
    for (const path of sources) {
      const text = readFileSync(path, 'utf8')
      expect(text, path).not.toContain('orca.dev')
      expect(text, path).not.toContain('onorca.dev')
      expect(text, path).not.toContain('stablyai')
    }
  })
})
