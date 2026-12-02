import http from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MiotsuAuthenticationPin } from '../../../shared/miotsu/miotsu-connection-types'
import type { MiotsuStoredConnection } from '../../../shared/miotsu/miotsu-credential-types'
import { requestMiotsuApi, mapStatusFailure, type MiotsuApiTransport } from './miotsu-api-client'

type SeenRequest = { method: string; headers: http.IncomingHttpHeaders; url: string }

let server: http.Server | undefined
const originalTlsEnv = process.env.NODE_TLS_REJECT_UNAUTHORIZED

afterEach(async () => {
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()))
    server = undefined
  }
  if (originalTlsEnv === undefined) {
    delete process.env.NODE_TLS_REJECT_UNAUTHORIZED
  } else {
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = originalTlsEnv
  }
  vi.restoreAllMocks()
})

describe('Miotsu API client production transport', () => {
  it('sends an Authorization Bearer header through the pinned socket', async () => {
    const seen = await serve((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify({ items: [], nextCursor: null }))
    })
    const token = `sct_${'a'.repeat(32)}`

    const result = await requestMiotsuApi({
      connection: connectionFor(seen.port, {
        type: 'api-key',
        header: 'Authorization',
        scheme: 'Bearer'
      }),
      token,
      path: '/projects?limit=1'
    })

    expect(result.ok).toBe(true)
    expect(seen.requests).toHaveLength(1)
    expect(seen.requests[0]).toMatchObject({ method: 'GET' })
    expect(seen.requests[0].headers.authorization).toBe(`Bearer ${token}`)
    expect(seen.requests[0].headers['x-api-key']).toBeUndefined()
    expect(seen.requests[0].url).not.toContain(token)
  })

  it('sends DELETE and the x-api-key header through the pinned socket', async () => {
    const seen = await serve((_request, response) => response.writeHead(204).end())
    const token = `sct_${'b'.repeat(32)}`

    const result = await requestMiotsuApi({
      connection: connectionFor(seen.port, { type: 'api-key', header: 'x-api-key' }),
      token,
      path: '/tokens/current',
      method: 'DELETE'
    })

    expect(result).toMatchObject({ ok: true, status: 204, json: null })
    expect(seen.requests[0]).toMatchObject({ method: 'DELETE' })
    expect(seen.requests[0].headers['x-api-key']).toBe(token)
    expect(seen.requests[0].url).not.toContain(token)
  })

  it('treats the actual wire status as the revoke outcome', async () => {
    const seen = await serve((_request, response) => {
      response.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
      response.end(JSON.stringify({ error: { code: 'upstream_error' } }))
    })

    const result = await requestMiotsuApi({
      connection: connectionFor(seen.port, { type: 'api-key', header: 'x-api-key' }),
      token: `sct_${'c'.repeat(32)}`,
      path: '/tokens/current',
      method: 'DELETE'
    })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.code).toBe('server_error')
      expect(result.error.status).toBe(500)
    }
    expect(seen.requests[0].method).toBe('DELETE')
  })
})

describe('Miotsu API client safety', () => {
  it('drops an unknown or token-bearing error code from the renderer-visible detail', () => {
    const token = `sct_${'d'.repeat(32)}`
    const leaked = mapStatusFailure(403, JSON.stringify({ error: { code: token } }), token)
    expect(leaked.detail).toBeUndefined()

    const unknown = mapStatusFailure(409, JSON.stringify({ error: { code: 'made_up' } }), token)
    expect(unknown.detail).toBeUndefined()

    const known = mapStatusFailure(
      403,
      JSON.stringify({ error: { code: 'insufficient_scope' } }),
      token
    )
    expect(known.detail).toBe('insufficient_scope')
  })

  it('refuses to send a token while certificate validation is disabled', async () => {
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
    let calls = 0
    const transport: MiotsuApiTransport = {
      async request() {
        calls += 1
        return new Response(null, { status: 204 })
      }
    }

    const result = await requestMiotsuApi({
      connection: connectionFor(443, { type: 'api-key', header: 'x-api-key' }),
      token: `sct_${'e'.repeat(32)}`,
      path: '/projects?limit=1',
      transport
    })

    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.code).toBe('transport')
      expect(result.error.detail).toBe('tls_untrusted')
    }
    expect(calls).toBe(0)
  })
})

function connectionFor(
  port: number,
  authentication: MiotsuAuthenticationPin
): Pick<MiotsuStoredConnection, 'apiBaseUrl' | 'pinnedAddresses' | 'authentication'> {
  return {
    apiBaseUrl: `http://127.0.0.1:${port}/api/integrations/saelix-connect/v1`,
    pinnedAddresses: { '127.0.0.1': ['127.0.0.1'] },
    authentication
  }
}

async function serve(
  handle: (request: http.IncomingMessage, response: http.ServerResponse) => void
): Promise<{ port: number; requests: SeenRequest[] }> {
  const requests: SeenRequest[] = []
  const created = http.createServer((request, response) => {
    requests.push({
      method: request.method ?? '',
      headers: request.headers,
      url: request.url ?? ''
    })
    handle(request, response)
  })
  server = created
  await new Promise<void>((resolve) => created.listen(0, '127.0.0.1', resolve))
  const address = created.address()
  if (!address || typeof address === 'string') {
    throw new Error('server is not listening on a port')
  }
  return { port: address.port, requests }
}
