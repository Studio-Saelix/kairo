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

/** Reads at most `maxBytes` of a response body, cancelling the stream on overflow. */
async function readBodyWithin(response: Response, maxBytes: number): Promise<string | null> {
  if (!response.body) {
    return ''
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      if (!value) {
        continue
      }
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        return null
      }
      chunks.push(value)
    }
  } catch {
    await reader.cancel().catch(() => undefined)
    return null
  }
  return Buffer.concat(chunks).toString('utf8')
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
    cache: 'no-store',
    // A redirect must fail in the transport, before the next hop can carry the request elsewhere.
    redirect: 'error',
    credentials: 'omit',
    referrer: '',
    referrerPolicy: 'no-referrer'
  })
  if (!response.ok || response.redirected) {
    await response.body?.cancel().catch(() => undefined)
    return null
  }
  // Defense in depth for a transport that reports a final URL anyway.
  if (response.url && !isKairoContentFeedUrl(response.url)) {
    await response.body?.cancel().catch(() => undefined)
    return null
  }
  const contentLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel().catch(() => undefined)
    return null
  }
  return readBodyWithin(response, maxBytes)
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
