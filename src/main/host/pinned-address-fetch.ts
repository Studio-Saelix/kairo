import http from 'node:http'
import https from 'node:https'
import type { LookupFunction } from 'node:net'
import { isIP } from 'node:net'
import { NULL_BODY_STATUSES } from '../network/readable-web-body'

export type PinnedEndpoint = { address: string }

export type PinnedRequestOptions = {
  /** Extra trust anchors; certificate validation itself is never optional. */
  ca?: string[]
}

function pinnedLookup(endpoints: PinnedEndpoint[]): LookupFunction {
  const addresses = endpoints.map(({ address }) => ({
    address,
    family: isIP(address.split('%')[0]) === 6 ? 6 : 4
  }))
  // Async like dns.lookup: tls.connect assumes the dial starts after it returns, so a sync
  // callback whose connect fails at once destroys the socket before any error listener exists.
  return (_hostname, options, callback) =>
    process.nextTick(() =>
      options.all
        ? callback(null, addresses)
        : callback(null, addresses[0].address, addresses[0].family)
    )
}

/** GET that connects only to the pre-validated addresses; URL host keeps Host/SNI, redirects are returned for the caller to re-validate. */
export function fetchWithPinnedAddresses(
  url: string,
  init: RequestInit,
  endpoints: PinnedEndpoint[],
  options: PinnedRequestOptions = {}
): Promise<Response> {
  const { signal } = init
  if (signal?.aborted) {
    return Promise.reject(signal.reason)
  }
  const target = new URL(url)
  const client = target.protocol === 'https:' ? https : http
  const body = requestBody(init.body)
  const headers = requestHeaders(init.headers)
  if (
    body !== undefined &&
    headers['content-length'] === undefined &&
    headers['transfer-encoding'] === undefined
  ) {
    headers['content-length'] = String(Buffer.byteLength(body))
  }
  return new Promise((resolve, reject) => {
    const request = client.request(
      target,
      {
        agent: false,
        lookup: pinnedLookup(endpoints),
        method: init.method ?? 'GET',
        headers,
        // A pinned fetch must validate the certificate even if the process disabled it.
        rejectUnauthorized: true,
        ...(options.ca === undefined ? {} : { ca: options.ca }),
        ...(signal ? { signal } : {})
      },
      (response) => {
        try {
          resolve(toResponse(response, request))
        } catch (error) {
          response.destroy()
          request.destroy()
          reject(error)
        }
      }
    )
    request.on('error', reject)
    request.end(body)
  })
}

function requestHeaders(headers: RequestInit['headers']): Record<string, string> {
  return Object.fromEntries(new Headers(headers).entries())
}

function requestBody(body: RequestInit['body']): string | Buffer | undefined {
  if (body === null || body === undefined) {
    return undefined
  }
  if (typeof body === 'string') {
    return body
  }
  if (Buffer.isBuffer(body)) {
    return body
  }
  if (body instanceof Uint8Array) {
    return Buffer.from(body)
  }
  throw new TypeError('fetchWithPinnedAddresses supports only string or byte request bodies')
}

function toResponse(response: http.IncomingMessage, request: http.ClientRequest): Response {
  const headers = new Headers()
  for (const [key, value] of Object.entries(response.headers)) {
    if (value !== undefined) {
      headers.set(key, Array.isArray(value) ? value.join(', ') : value)
    }
  }
  const status = response.statusCode ?? 0
  if (status >= 300 && status < 400) {
    response.destroy()
    return new Response(null, { headers, status })
  }
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      response.on('data', (chunk: Buffer) => controller.enqueue(new Uint8Array(chunk)))
      response.on('end', () => controller.close())
      response.on('error', (error) => controller.error(error))
    },
    cancel: () => {
      response.destroy()
      request.destroy()
    }
  })
  return new Response(NULL_BODY_STATUSES.has(status) ? null : body, { headers, status })
}
