import http from 'node:http'
import { rm } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { MiotsuConnectionService } from './miotsu-connection-service'
import {
  manifestFromFixture,
  memorySecretStore,
  temporaryCredentialStore,
  testToken
} from './miotsu-credential-test-fixture'

type SeenRequest = {
  method: string
  url: string
  headers: http.IncomingHttpHeaders
  body: string
}

let server: http.Server | undefined
const directories: string[] = []

afterEach(async () => {
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()))
    server = undefined
  }
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })))
})

describe('Miotsu credential flow over the production pinned transport', () => {
  it('connects, verifies and disconnects with the method and token header on the wire', async () => {
    const { port, requests } = await startServer()
    const baseUrl = `http://127.0.0.1:${port}`
    const { store, directory } = await temporaryCredentialStore(memorySecretStore())
    directories.push(directory)
    const service = new MiotsuConnectionService({ store })
    const token = testToken()

    const connected = await service.connect({ baseUrl, token, allowLoopbackHttp: true })
    expect(connected.ok).toBe(true)
    expect(JSON.stringify(connected)).not.toContain(token)

    const verified = await service.verify()
    expect(verified.ok).toBe(true)
    expect(JSON.stringify(verified)).not.toContain(token)

    const disconnected = await service.disconnect()
    expect(disconnected).toMatchObject({ ok: true, revoked: true })

    const reads = requests.filter((request) => request.url.includes('/projects?limit=1'))
    expect(reads.length).toBeGreaterThanOrEqual(2)
    for (const read of reads) {
      expect(read.method).toBe('GET')
      expect(read.headers['x-api-key']).toBe(token)
    }
    const introspections = requests.filter(
      (request) => request.method === 'GET' && request.url.endsWith('/tokens/current')
    )
    expect(introspections.length).toBeGreaterThanOrEqual(2)
    for (const introspection of introspections) {
      expect(introspection.headers['x-api-key']).toBe(token)
    }
    const revoke = requests.find(
      (request) => request.method === 'DELETE' && request.url.endsWith('/tokens/current')
    )
    expect(revoke?.headers['x-api-key']).toBe(token)
    for (const request of requests) {
      expect(request.url).not.toContain(token)
      expect(request.body).not.toContain(token)
    }

    const status = await service.status()
    expect(status.ok && status.connections).toHaveLength(0)
  })
})

async function startServer(): Promise<{ port: number; requests: SeenRequest[] }> {
  const requests: SeenRequest[] = []
  let manifest: Record<string, unknown> = {}
  const created = http.createServer((request, response) => {
    let body = ''
    request.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8')
    })
    request.on('end', () => {
      requests.push({
        method: request.method ?? '',
        url: request.url ?? '',
        headers: request.headers,
        body
      })
      const url = request.url ?? ''
      if (url.endsWith('/.well-known/saelix-connect')) {
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        response.end(JSON.stringify(manifest))
        return
      }
      if (url.includes('/projects?limit=1')) {
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        response.end(JSON.stringify({ items: [], nextCursor: null }))
        return
      }
      if (url.endsWith('/tokens/current') && request.method === 'GET') {
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        response.end(
          JSON.stringify({
            id: 'token-1',
            prefix: 'sct_test',
            scopes: ['project:read'],
            projectIds: [],
            createdAt: '2026-06-01T00:00:00.000Z',
            expiresAt: null,
            lastUsedAt: null,
            revokedAt: null
          })
        )
        return
      }
      if (url.endsWith('/tokens/current') && request.method === 'DELETE') {
        response.writeHead(204).end()
        return
      }
      response.writeHead(404).end()
    })
  })
  server = created
  await new Promise<void>((resolve) => created.listen(0, '127.0.0.1', resolve))
  const address = created.address()
  if (!address || typeof address === 'string') {
    throw new Error('server is not listening on a port')
  }
  const origin = `http://127.0.0.1:${address.port}`
  manifest = localManifest(origin)
  return { port: address.port, requests }
}

function localManifest(origin: string): Record<string, unknown> {
  const manifest = manifestFromFixture()
  const api = manifest.api
  const web = manifest.web
  if (!isRecord(api) || !isRecord(web)) {
    throw new Error('the manifest fixture is missing api or web')
  }
  manifest.api = {
    ...api,
    baseUrl: `${origin}/api/integrations/saelix-connect/v1`
  }
  manifest.web = { ...web, baseUrl: origin }
  return manifest
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
