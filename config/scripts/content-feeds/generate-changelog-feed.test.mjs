import { describe, expect, it } from 'vitest'
import {
  MAX_OUTPUT_BYTES,
  buildChangelogEntries,
  isKairoContentUrl,
  releaseToChangelogEntry,
  serializeChangelog
} from './generate-changelog-feed.mjs'

const coordinates = {
  owner: 'Studio-Saelix',
  repo: 'kairo',
  webUrl: 'https://github.com/Studio-Saelix/kairo',
  rawPrefix: 'https://raw.githubusercontent.com/Studio-Saelix/kairo/'
}

describe('changelog feed generator', () => {
  it('maps release notes to a strict text changelog entry without media', () => {
    const entry = releaseToChangelogEntry(
      {
        tag_name: 'v1.2.3',
        name: 'Faster terminals',
        body: '## Changes\n\n![demo](https://raw.githubusercontent.com/Studio-Saelix/kairo/main/src/shared/content-feeds/demo.gif)',
        html_url: 'https://github.com/Studio-Saelix/kairo/releases/tag/v1.2.3'
      },
      coordinates
    )
    expect(entry).toEqual({
      version: '1.2.3',
      title: 'Faster terminals',
      description:
        '## Changes\n\n![demo](https://raw.githubusercontent.com/Studio-Saelix/kairo/main/src/shared/content-feeds/demo.gif)',
      releaseNotesUrl: 'https://github.com/Studio-Saelix/kairo/releases/tag/v1.2.3'
    })
    expect(entry).not.toHaveProperty('mediaUrl')
  })

  it('drops drafts, malformed tags, and empty notes', () => {
    const entry = releaseToChangelogEntry(
      {
        tag_name: 'v1.2.4',
        name: '',
        body: '![demo](https://orca.dev/tracker.gif)',
        html_url: 'https://orca.dev/releases/tag/v1.2.4'
      },
      coordinates
    )
    expect(entry).toEqual({
      version: '1.2.4',
      title: '1.2.4',
      description: '![demo](https://orca.dev/tracker.gif)',
      releaseNotesUrl: 'https://github.com/Studio-Saelix/kairo/releases/tag/v1.2.4'
    })
    expect(
      releaseToChangelogEntry({ draft: true, tag_name: 'v1.2.5', body: 'x' }, coordinates)
    ).toBe(null)
    expect(releaseToChangelogEntry({ tag_name: 'nightly', body: 'x' }, coordinates)).toBe(null)
    expect(releaseToChangelogEntry({ tag_name: 'v1.2.6', body: '  ' }, coordinates)).toBe(null)
  })

  it('keeps the first entry per version in API order', () => {
    const entries = buildChangelogEntries(
      [
        { tag_name: 'v2.0.0', body: 'new' },
        { tag_name: 'v2.0.0', body: 'duplicate' },
        { tag_name: 'v1.9.0', body: 'old' }
      ],
      coordinates
    )
    expect(entries.map((entry) => entry.version)).toEqual(['2.0.0', '1.9.0'])
  })

  it('stops before the serialized feed crosses the client byte cap', () => {
    const releases = Array.from({ length: 200 }, (_, i) => ({
      tag_name: `v1.${i}.0`,
      name: 'Long release',
      body: 'x'.repeat(4000)
    }))
    const entries = buildChangelogEntries(releases, coordinates)
    const text = serializeChangelog(entries)
    expect(entries.length).toBeLessThan(200)
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(MAX_OUTPUT_BYTES)
  })

  it('accepts only repository-owned feed URLs', () => {
    expect(isKairoContentUrl(`${coordinates.webUrl}/releases/tag/v1`, coordinates)).toBe(true)
    expect(
      isKairoContentUrl('https://raw.githubusercontent.com/Studio-Saelix/kairo/main/x', coordinates)
    ).toBe(true)
    expect(isKairoContentUrl('https://orca.dev/x', coordinates)).toBe(false)
    expect(
      isKairoContentUrl(
        'https://raw.githubusercontent.com/Studio-Saelix/kairo-evil/main/x',
        coordinates
      )
    ).toBe(false)
  })
})
