import { describe, expect, it, vi } from 'vitest'
import { KAIRO_CHANGELOG_FEED_URL } from '../../shared/content-feeds/kairo-content-feeds'
import {
  fetchKairoContentFeedJson,
  fetchKairoContentFeedText,
  type ContentFeedFetch
} from './fetch-kairo-content-feed'

function mockFetch(
  body: string,
  init?: ResponseInit & {
    contentLength?: number
    responseUrl?: string
    redirected?: boolean
  }
): ContentFeedFetch {
  return vi.fn(async () => {
    const headers = new Headers(init?.headers)
    if (init?.contentLength !== undefined) {
      headers.set('content-length', String(init.contentLength))
    }
    const response = new Response(body, { ...init, headers })
    if (init?.responseUrl) {
      Object.defineProperty(response, 'url', { value: init.responseUrl })
    }
    if (init?.redirected) {
      Object.defineProperty(response, 'redirected', { value: true })
    }
    return response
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

  it('sends no credentials or referrer and rejects redirects at the transport', async () => {
    const fetchImpl = mockFetch('{"models":[]}')
    await fetchKairoContentFeedJson(KAIRO_CHANGELOG_FEED_URL, { fetchImpl })
    expect(fetchImpl).toHaveBeenCalledWith(
      KAIRO_CHANGELOG_FEED_URL,
      expect.objectContaining({
        redirect: 'error',
        credentials: 'omit',
        referrer: '',
        referrerPolicy: 'no-referrer',
        cache: 'no-store'
      })
    )
  })

  it('parses a JSON feed from a Kairo-owned URL', async () => {
    const fetchImpl = mockFetch('{"models":[]}')
    await expect(
      fetchKairoContentFeedJson(KAIRO_CHANGELOG_FEED_URL, { fetchImpl })
    ).resolves.toEqual({ models: [] })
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

  it('cancels a chunked body as soon as it passes the cap', async () => {
    let cancelled = false
    const fetchImpl = vi.fn(async () => {
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (let i = 0; i < 10; i++) {
              controller.enqueue(new Uint8Array(8))
            }
            controller.close()
          },
          cancel() {
            cancelled = true
          }
        })
      )
    })
    await expect(
      fetchKairoContentFeedJson(KAIRO_CHANGELOG_FEED_URL, { fetchImpl, maxBytes: 16 })
    ).resolves.toBeNull()
    expect(cancelled).toBe(true)
  })

  it('refuses a followed redirect and a redirect that leaves the Kairo repository', async () => {
    await expect(
      fetchKairoContentFeedJson(KAIRO_CHANGELOG_FEED_URL, {
        fetchImpl: mockFetch('[]', { redirected: true })
      })
    ).resolves.toBeNull()

    await expect(
      fetchKairoContentFeedJson(KAIRO_CHANGELOG_FEED_URL, {
        fetchImpl: mockFetch('[]', { responseUrl: 'https://orca.dev/whats-new/changelog.json' })
      })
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
