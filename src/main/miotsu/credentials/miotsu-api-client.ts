import { resolveMiotsuApiRequestUrl } from '../../../shared/miotsu/miotsu-api-request'
import type {
  MiotsuCredentialError,
  MiotsuStoredConnection
} from '../../../shared/miotsu/miotsu-credential-types'
import { systemMiotsuDiscoveryTransport } from '../discovery/miotsu-discovery-fetch'
import { readMiotsuJsonBody, type MiotsuResponseLimits } from '../issues/miotsu-response-guard'
import {
  authenticationHeader,
  cancelBody,
  mapStatusFailure,
  mapTransportFailure,
  readBody
} from './miotsu-api-response'

const ERROR_BODY_MAX_BYTES = 64 * 1024
const SUCCESS_BODY_MAX_BYTES = 1024 * 1024
const DEFAULT_TIMEOUT_MS = 30_000

export { authenticationHeader, mapStatusFailure } from './miotsu-api-response'

export type MiotsuApiTransport = {
  request(url: string, init: RequestInit, addresses: readonly string[]): Promise<Response>
}

export type MiotsuApiRequest = {
  connection: Pick<MiotsuStoredConnection, 'apiBaseUrl' | 'pinnedAddresses' | 'authentication'>
  token: string
  path: string
  method?: 'GET' | 'DELETE' | 'POST'
  /** Write-only headers such as `Idempotency-Key` and `If-Match`. The credential pin wins. */
  headers?: Readonly<Record<string, string>>
  /** Serialized as JSON with the profile Content-Type. Never carries a token. */
  body?: unknown
  transport?: MiotsuApiTransport
  timeoutMs?: number
  /** When set, the body is read inside the decoded-byte, depth, array and decompression caps. */
  limits?: MiotsuResponseLimits
}

export type MiotsuApiResponse =
  | {
      ok: true
      status: number
      json: unknown
      /** Lowercased response header names; `etag` and `idempotent-replayed` are the used ones. */
      headers: Readonly<Record<string, string>>
    }
  | { ok: false; error: MiotsuCredentialError }

/**
 * Sends one credential-bearing request to the pinned API address. Redirects are never followed:
 * a credential must not reach an address discovery did not pin. REQ-039, REQ-043 and REQ-052.
 */
export async function requestMiotsuApi(request: MiotsuApiRequest): Promise<MiotsuApiResponse> {
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    return {
      ok: false,
      error: {
        code: 'transport',
        message: 'Kairo refuses to send a Miotsu token while certificate validation is disabled.',
        detail: 'tls_untrusted'
      }
    }
  }
  const resolved = resolveMiotsuApiRequestUrl(
    request.connection.apiBaseUrl,
    request.path,
    request.connection.pinnedAddresses
  )
  if (!resolved.ok) {
    return {
      ok: false,
      error: {
        code: 'invalid_request',
        message: `Kairo cannot build the Miotsu API request: ${resolved.reason}`
      }
    }
  }
  const transport = request.transport ?? systemMiotsuDiscoveryTransport
  const method = request.method ?? 'GET'
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...request.headers,
    ...authenticationHeader(request.connection.authentication, request.token)
  }
  if (request.body !== undefined) {
    headers['Content-Type'] = 'application/json; charset=utf-8'
  }
  let response: Response
  try {
    response = await transport.request(
      resolved.url,
      {
        method,
        headers,
        ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
        redirect: 'manual',
        signal: AbortSignal.timeout(request.timeoutMs ?? DEFAULT_TIMEOUT_MS)
      },
      resolved.addresses
    )
  } catch (error) {
    return { ok: false, error: mapTransportFailure(error) }
  }

  if (response.status >= 300 && response.status < 400) {
    await cancelBody(response)
    return {
      ok: false,
      error: {
        code: 'redirect_rejected',
        message:
          'The Miotsu API redirected a credential-bearing request. Kairo will not follow it; re-run discovery.',
        status: response.status
      }
    }
  }
  if (response.status < 200 || response.status >= 300) {
    const body = await readBody(response, ERROR_BODY_MAX_BYTES)
    const retryAfter = response.headers.get('retry-after')
    await cancelBody(response)
    return {
      ok: false,
      error: mapStatusFailure(response.status, body, request.token, retryAfter)
    }
  }
  if (method === 'DELETE' || response.status === 204) {
    const responseHeadersValue = responseHeaders(response)
    await cancelBody(response)
    return { ok: true, status: response.status, json: null, headers: responseHeadersValue }
  }
  const responseHeadersValue = responseHeaders(response)
  if (request.limits !== undefined) {
    const body = await readMiotsuJsonBody(response, request.limits)
    return body.ok
      ? { ok: true, status: response.status, json: body.json, headers: responseHeadersValue }
      : { ok: false, error: body.error }
  }
  const body = await readBody(response, SUCCESS_BODY_MAX_BYTES)
  if (body === null) {
    return {
      ok: false,
      error: {
        code: 'invalid_response',
        message: 'The Miotsu API response was too large or unreadable.',
        status: response.status
      }
    }
  }
  try {
    return {
      ok: true,
      status: response.status,
      json: JSON.parse(body),
      headers: responseHeadersValue
    }
  } catch {
    return {
      ok: false,
      error: {
        code: 'invalid_response',
        message: 'The Miotsu API did not return valid JSON.',
        status: response.status
      }
    }
  }
}

function responseHeaders(response: Response): Readonly<Record<string, string>> {
  const headers: Record<string, string> = {}
  response.headers.forEach((value, name) => {
    headers[name.toLowerCase()] = value
  })
  return headers
}
