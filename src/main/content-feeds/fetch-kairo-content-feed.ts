import { isKairoContentFeedUrl } from '../../shared/content-feeds/kairo-content-feeds'

export const KAIRO_CONTENT_FEED_MAX_BYTES = 256 * 1024
const KAIRO_CONTENT_FEED_TIMEOUT_MS = 5000
const KAIRO_CONTENT_FEED_SIGNATURE_MAX_BYTES = 4 * 1024

export type ContentFeedFetch = (url: string, init?: RequestInit) => Promise<Response>

export type FetchKairoContentFeedOptions = {
  fetchImpl: ContentFeedFetch
  maxBytes?: number
  timeoutMs?: number
}

/** Reads a Kairo-owned feed, refusing any other origin before a request is made. */
export async function fetchKairoContentFeedText(
  url: string,
  options: FetchKairoContentFeedOptions
): Promise<string | null> {
  if (!isKairoContentFeedUrl(url)) {
    return null
  }
  const maxBytes = options.maxBytes ?? KAIRO_CONTENT_FEED_MAX_BYTES
  const response = await options.fetchImpl(url, {
    signal: AbortSignal.timeout(options.timeoutMs ?? KAIRO_CONTENT_FEED_TIMEOUT_MS),
    cache: 'no-store'
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    return null
  }
  // A redirect must not carry a Kairo-owned request to another origin.
  if (response.url && !isKairoContentFeedUrl(response.url)) {
    await response.body?.cancel().catch(() => undefined)
    return null
  }
  const contentLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel().catch(() => undefined)
    return null
  }
  const text = await response.text()
  return Buffer.byteLength(text, 'utf8') > maxBytes ? null : text
}

export async function fetchKairoContentFeedJson(
  url: string,
  options: FetchKairoContentFeedOptions
): Promise<unknown> {
  const text = await fetchKairoContentFeedText(url, options)
  if (text === null) {
    return null
  }
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export async function fetchKairoContentFeedSignature(
  url: string,
  options: FetchKairoContentFeedOptions
): Promise<string | null> {
  return fetchKairoContentFeedText(url, {
    ...options,
    maxBytes: KAIRO_CONTENT_FEED_SIGNATURE_MAX_BYTES
  })
}
