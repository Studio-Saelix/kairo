import { describe, expect, it, vi } from 'vitest'
import { KAIRO_CHANGELOG_FEED_URL } from '../../shared/content-feeds/kairo-content-feeds'
import {
  fetchKairoContentFeedJson,
  fetchKairoContentFeedText,
  type ContentFeedFetch
} from './fetch-kairo-content-feed'

function mockFetch(
  body: string,
  init?: ResponseInit & { contentLength?: number }
): ContentFeedFetch {
  return vi.fn(async () => {
    const headers = new Headers(init?.headers)
    if (init?.contentLength !== undefined) {
      headers.set('content-length', String(init.contentLength))
    }
    return new Response(body, { ...init, headers })
  })
}

describe('Kairo content feed fetch', () => {
  it('does not request an origin outside the Kairo repository', async () => {
    const fetchImpl = mockFetch('[]')
    await expect(
      fetchKairoContentFeedText('https://orca.dev/whats-new/changelog.json', { fetchImpl })
    ).resolves.toBeNull()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('parses a JSON feed from a Kairo-owned URL', async () => {
    const fetchImpl = mockFetch('{"models":[]}')
    await expect(
      fetchKairoContentFeedJson(KAIRO_CHANGELOG_FEED_URL, { fetchImpl })
    ).resolves.toEqual({ models: [] })
    expect(fetchImpl).toHaveBeenCalledWith(KAIRO_CHANGELOG_FEED_URL, expect.anything())
  })

  it('refuses a response above the size limit', async () => {
    const fetchImpl = mockFetch('{"models":[]}', { contentLength: 4096 })
    await expect(
      fetchKairoContentFeedJson(KAIRO_CHANGELOG_FEED_URL, { fetchImpl, maxBytes: 32 })
    ).resolves.toBeNull()

    const streamed = mockFetch('x'.repeat(64))
    await expect(
      fetchKairoContentFeedJson(KAIRO_CHANGELOG_FEED_URL, { fetchImpl: streamed, maxBytes: 32 })
    ).resolves.toBeNull()
  })

  it('refuses a failed response and malformed JSON', async () => {
    await expect(
      fetchKairoContentFeedJson(KAIRO_CHANGELOG_FEED_URL, {
        fetchImpl: mockFetch('[]', { status: 500 })
      })
    ).resolves.toBeNull()
    await expect(
      fetchKairoContentFeedJson(KAIRO_CHANGELOG_FEED_URL, {
        fetchImpl: mockFetch('not json')
      })
    ).resolves.toBeNull()
  })
})
