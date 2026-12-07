import { rm } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SecretSealing } from '../../../shared/secure-storage/secret-store'
import { MiotsuConnectionService } from './miotsu-connection-service'
import { MiotsuCredentialStore, MiotsuCredentialStoreError } from './miotsu-credential-store'
import {
  fakeMiotsuServer,
  manifestFromFixture,
  memorySecretStore,
  readTree,
  temporaryCredentialStore,
  TEST_MANIFEST_ORIGIN,
  testToken,
  tokenSnapshot
} from './miotsu-credential-test-fixture'

const directories: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })))
})

describe('Miotsu connection service', () => {
  it('connects, reports status, disconnects and revokes the remote token', async () => {
    const { store, directory } = await trackStore()
    const server = fakeMiotsuServer({
      introspect: () =>
        jsonResponse(
          tokenSnapshot({ expiresAt: '2026-09-01T00:00:00.000Z', projectIds: ['project-1'] }),
          200
        )
    })
    const service = new MiotsuConnectionService({
      store,
      discoveryTransport: server.transport,
      apiTransport: server.transport,
      now: () => Date.parse('2026-06-01T12:00:00.000Z')
    })
    const token = testToken()

    const connected = await service.connect({
      baseUrl: TEST_MANIFEST_ORIGIN,
      token,
      account: 'work',
      expiresAt: '2026-09-01T00:00:00.000Z'
    })
    expect(connected.ok).toBe(true)
    if (connected.ok) {
      expect(connected.status).toMatchObject({
        installationId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
        apiOrigin: TEST_MANIFEST_ORIGIN,
        account: 'work',
        level: 2,
        scopes: ['project:read'],
        projectIds: ['project-1'],
        tokenPrefix: expect.stringMatching(/^sct_.{4}…$/),
        expiresAt: '2026-09-01T00:00:00.000Z',
        credentialPresent: true
      })
    }

    const status = await service.status()
    expect(status.ok).toBe(true)
    if (status.ok) {
      expect(status.connections).toHaveLength(1)
      expect(status.credentialProtection).toEqual({ kind: 'os-keychain' })
      expect(JSON.stringify(status)).not.toContain(token)
    }

    const disconnected = await service.disconnect({ account: 'work' })
    expect(disconnected).toMatchObject({ ok: true, revoked: true })

    expect(
      server.requests.some(
        (request) => request.method === 'DELETE' && request.url.endsWith('/tokens/current')
      )
    ).toBe(true)
    const after = await service.status()
    expect(after.ok && after.connections).toHaveLength(0)
    const files = await readTree(directory)
    expect(files.some((file) => file.text.includes(token))).toBe(false)
    expect(files.some((file) => file.path.endsWith('.enc'))).toBe(false)
  })

  it('removes the connection when its sealed token can no longer be decrypted', async () => {
    const { store, directory } = await trackStore()
    const server = fakeMiotsuServer({})
    const service = new MiotsuConnectionService({
      store,
      discoveryTransport: server.transport,
      apiTransport: server.transport
    })
    expect((await service.connect({ baseUrl: TEST_MANIFEST_ORIGIN, token: testToken() })).ok).toBe(
      true
    )

    const brokenSecrets = memorySecretStore()
    const broken = new MiotsuCredentialStore({
      baseDirectory: directory,
      secretStore: () => ({
        ...brokenSecrets,
        decryptString: () => {
          throw new Error('keychain locked')
        }
      })
    })
    const result = await new MiotsuConnectionService({ store: broken }).disconnect()

    expect(result).toMatchObject({ ok: true, revoked: false, credentialUnreadable: true })
    const status = await new MiotsuConnectionService({ store }).status()
    expect(status.ok && status.connections).toHaveLength(0)
    const files = await readTree(directory)
    expect(files.some((file) => file.path.endsWith('.enc'))).toBe(false)
  })

  it('removes only the unreadable connection when a second connection is healthy', async () => {
    const { store, directory } = await trackStore()
    const server = fakeMiotsuServer({})
    const service = new MiotsuConnectionService({
      store,
      discoveryTransport: server.transport,
      apiTransport: server.transport
    })
    const workToken = testToken()
    const personalToken = testToken()
    expect(
      (await service.connect({ baseUrl: TEST_MANIFEST_ORIGIN, token: workToken, account: 'work' }))
        .ok
    ).toBe(true)
    expect(
      (
        await service.connect({
          baseUrl: TEST_MANIFEST_ORIGIN,
          token: personalToken,
          account: 'personal'
        })
      ).ok
    ).toBe(true)

    const baseSecrets = memorySecretStore()
    const broken = new MiotsuCredentialStore({
      baseDirectory: directory,
      secretStore: () => ({
        ...baseSecrets,
        decryptString: (cipher) => {
          const token = baseSecrets.decryptString(cipher)
          if (token === workToken) {
            throw new Error('keychain locked')
          }
          return token
        }
      })
    })
    const ambiguous = await new MiotsuConnectionService({ store: broken }).disconnect()
    expect(ambiguous).toMatchObject({ ok: false, error: { code: 'ambiguous_connection' } })

    const removed = await new MiotsuConnectionService({ store: broken }).disconnect({
      account: 'work'
    })
    expect(removed).toMatchObject({ ok: true, credentialUnreadable: true })
    const status = await new MiotsuConnectionService({ store }).status()
    expect(status.ok && status.connections.map((connection) => connection.account)).toEqual([
      'personal'
    ])
  })

  it('keeps the connection when the token read fails for a reason other than decryption', async () => {
    const { store } = await trackStore()
    const server = fakeMiotsuServer({})
    const service = new MiotsuConnectionService({
      store,
      discoveryTransport: server.transport,
      apiTransport: server.transport
    })
    expect(
      (
        await service.connect({
          baseUrl: TEST_MANIFEST_ORIGIN,
          token: testToken(),
          account: 'work'
        })
      ).ok
    ).toBe(true)
    vi.spyOn(store, 'readToken').mockRejectedValue(
      new MiotsuCredentialStoreError('storage_failed', 'Kairo could not read the saved token.')
    )

    expect(await service.disconnect({ account: 'work' })).toMatchObject({
      ok: false,
      connectionKept: true,
      tokenDeleted: false,
      error: { code: 'storage_failed' }
    })
    const status = await new MiotsuConnectionService({ store }).status()
    expect(status.ok && status.connections).toHaveLength(1)
  })

  it('persists and reports the introspected scopes and projects, not the manifest write scopes', async () => {
    const { store } = await trackStore()
    const introspected = {
      scopes: ['project:read', 'issue:read', 'issue:create'],
      projectIds: ['project-1', 'project-2']
    }
    const server = fakeMiotsuServer({
      introspect: () => jsonResponse(tokenSnapshot(introspected), 200),
      verify: () =>
        jsonResponse(
          {
            items: [
              {
                projectId: '1',
                projectRef: 'acme.MKT',
                projectKey: 'MKT',
                name: 'Marketing',
                description: '',
                status: 'active',
                archived: false,
                webUrl: `${TEST_MANIFEST_ORIGIN}/acme/MKT`,
                createdAt: '2026-01-01T00:00:00.000Z',
                archivedAt: null
              }
            ],
            nextCursor: null
          },
          200
        )
    })
    const service = new MiotsuConnectionService({
      store,
      discoveryTransport: server.transport,
      apiTransport: server.transport
    })

    const connected = await service.connect({ baseUrl: TEST_MANIFEST_ORIGIN, token: testToken() })
    expect(connected.ok).toBe(true)
    if (connected.ok) {
      expect(connected.status.scopes).toEqual(introspected.scopes)
      expect(connected.status.projectIds).toEqual(introspected.projectIds)
      expect(connected.status.level).toBe(2)
    }

    const verified = await service.verify()
    expect(verified.ok).toBe(true)
    if (verified.ok) {
      expect(verified.verification.scopes).toEqual(introspected.scopes)
      expect(verified.verification.projectIds).toEqual(introspected.projectIds)
      expect(verified.verification.level).toBe(2)
      expect(verified.verification.identity.account).toBe('default')
    }

    const status = await service.status()
    expect(status.ok && status.connections[0].scopes).toEqual(introspected.scopes)
    expect(status.ok && status.connections[0].projectIds).toEqual(introspected.projectIds)
    expect(status.ok && status.connections[0].level).toBe(2)
  })

  it('refuses a connect whose introspection does not report the token scopes', async () => {
    const { store } = await trackStore()
    const server = fakeMiotsuServer({
      introspect: () => jsonResponse({ id: 'token-1', prefix: 'sct_test' }, 200)
    })
    const service = new MiotsuConnectionService({
      store,
      discoveryTransport: server.transport,
      apiTransport: server.transport
    })

    const connected = await service.connect({ baseUrl: TEST_MANIFEST_ORIGIN, token: testToken() })
    expect(connected.ok).toBe(false)
    if (!connected.ok) {
      expect(connected.error.code).toBe('invalid_response')
    }
    const status = await service.status()
    expect(status.ok && status.connections).toHaveLength(0)
  })

  it.each([
    { projectIds: [17], expected: ['17'] },
    { projectIds: [17, 'project-2', 17], expected: ['17', 'project-2'] },
    { projectIds: undefined, expected: [] }
  ])('normalises introspected project ids $projectIds', async ({ projectIds, expected }) => {
    const { store } = await trackStore()
    const server = fakeMiotsuServer({
      introspect: () => jsonResponse(tokenSnapshot({ projectIds }), 200)
    })
    const connected = await new MiotsuConnectionService({
      store,
      discoveryTransport: server.transport,
      apiTransport: server.transport
    }).connect({ baseUrl: TEST_MANIFEST_ORIGIN, token: testToken() })
    expect(connected.ok).toBe(true)
    if (connected.ok) {
      expect(connected.status.projectIds).toEqual(expected)
    }
  })

  it.each([[{ projectIds: [-1] }], [{ projectIds: [1.5] }], [{ projectIds: [''] }]])(
    'rejects an introspection with an invalid project id %#',
    async ({ projectIds }) => {
      const { store } = await trackStore()
      const server = fakeMiotsuServer({
        introspect: () => jsonResponse(tokenSnapshot({ projectIds }), 200)
      })
      const service = new MiotsuConnectionService({
        store,
        discoveryTransport: server.transport,
        apiTransport: server.transport
      })
      const connected = await service.connect({
        baseUrl: TEST_MANIFEST_ORIGIN,
        token: testToken()
      })
      expect(connected.ok).toBe(false)
      if (!connected.ok) {
        expect(connected.error.code).toBe('invalid_response')
      }
      const status = await service.status()
      expect(status.ok && status.connections).toHaveLength(0)
    }
  )

  it('refreshes the manifest identity and verification time on verify', async () => {
    const { store } = await trackStore()
    const first = fakeMiotsuServer({})
    const connected = await new MiotsuConnectionService({
      store,
      discoveryTransport: first.transport,
      apiTransport: first.transport,
      now: () => Date.parse('2026-06-01T12:00:00.000Z')
    }).connect({ baseUrl: TEST_MANIFEST_ORIGIN, token: testToken(), account: 'work' })
    expect(connected.ok).toBe(true)

    const changedManifest = manifestFromFixture()
    const application = changedManifest.application
    if (typeof application !== 'object' || application === null || Array.isArray(application)) {
      throw new Error('the manifest fixture has no application object')
    }
    changedManifest.application = { ...application, version: '0.2.0' }
    const changed = fakeMiotsuServer({ manifest: changedManifest })
    const verified = await new MiotsuConnectionService({
      store,
      discoveryTransport: changed.transport,
      apiTransport: changed.transport,
      now: () => Date.parse('2026-06-02T12:00:00.000Z')
    }).verify({ account: 'work' })

    expect(verified.ok).toBe(true)
    if (verified.ok) {
      expect(verified.verification.status.application.version).toBe('0.2.0')
      expect(verified.verification.status.lastVerifiedAt).toBe('2026-06-02T12:00:00.000Z')
      expect(verified.verification.status.tokenPrefix).toMatch(/^sct_.{4}…$/)
      expect(verified.verification.scopes).toEqual(['project:read'])
      expect(verified.verification.level).toBe(2)
      expect(verified.verification.capabilities.length).toBeGreaterThan(0)
    }
  })

  it('clears a recorded expiry that a successful verify contradicts', async () => {
    const { store } = await trackStore()
    const server = fakeMiotsuServer({})
    expect(
      (
        await new MiotsuConnectionService({
          store,
          discoveryTransport: server.transport,
          apiTransport: server.transport,
          now: () => Date.parse('2026-06-01T12:00:00.000Z')
        }).connect({
          baseUrl: TEST_MANIFEST_ORIGIN,
          token: testToken(),
          account: 'work',
          expiresAt: '2026-06-02T00:00:00.000Z'
        })
      ).ok
    ).toBe(true)

    const service = new MiotsuConnectionService({
      store,
      discoveryTransport: server.transport,
      apiTransport: server.transport,
      now: () => Date.parse('2026-07-01T12:00:00.000Z')
    })
    const verified = await service.verify({ account: 'work' })
    expect(verified.ok).toBe(true)
    if (verified.ok) {
      expect(verified.verification.status.expiresAt).toBeNull()
      expect(verified.verification.status.lastVerifiedAt).toBe('2026-07-01T12:00:00.000Z')
    }

    const status = await service.status()
    expect(status.ok && status.connections[0].expiresAt).toBeNull()
  })

  it('isolates a second account on the same instance', async () => {
    const { store } = await trackStore()
    const server = fakeMiotsuServer({})
    const service = new MiotsuConnectionService({
      store,
      discoveryTransport: server.transport,
      apiTransport: server.transport
    })

    expect(
      (
        await service.connect({
          baseUrl: TEST_MANIFEST_ORIGIN,
          token: testToken(),
          account: 'work'
        })
      ).ok
    ).toBe(true)
    expect(
      (
        await service.connect({
          baseUrl: TEST_MANIFEST_ORIGIN,
          token: testToken(),
          account: 'personal'
        })
      ).ok
    ).toBe(true)

    const status = await service.status()
    expect(status.ok && status.connections.map((connection) => connection.account).sort()).toEqual([
      'personal',
      'work'
    ])

    expect((await service.disconnect({ account: 'work' })).ok).toBe(true)
    const remaining = await service.status()
    expect(remaining.ok && remaining.connections.map((connection) => connection.account)).toEqual([
      'personal'
    ])
  })

  it('requires explicit re-confirmation when the manifest changes the authentication header', async () => {
    const { store } = await trackStore()
    const first = fakeMiotsuServer({})
    const service = new MiotsuConnectionService({
      store,
      discoveryTransport: first.transport,
      apiTransport: first.transport
    })
    const token = testToken()
    expect((await service.connect({ baseUrl: TEST_MANIFEST_ORIGIN, token })).ok).toBe(true)

    const changedManifest = manifestFromFixture()
    const changedApi = changedManifest.api
    if (typeof changedApi !== 'object' || changedApi === null || Array.isArray(changedApi)) {
      throw new Error('the manifest fixture has no api object')
    }
    changedManifest.api = {
      ...changedApi,
      authentication: [{ type: 'api-key', header: 'Authorization', scheme: 'Bearer' }]
    }
    const changed = fakeMiotsuServer({ manifest: changedManifest })
    const changedService = new MiotsuConnectionService({
      store,
      discoveryTransport: changed.transport,
      apiTransport: changed.transport
    })

    const refused = await changedService.connect({ baseUrl: TEST_MANIFEST_ORIGIN, token })
    expect(refused.ok).toBe(false)
    if (!refused.ok) {
      expect(refused.error.code).toBe('confirmation_required')
    }
    expect(changed.requests.some((request) => request.url.includes('/projects?limit=1'))).toBe(
      false
    )

    const confirmed = await changedService.connect({
      baseUrl: TEST_MANIFEST_ORIGIN,
      token,
      confirmAuthentication: true
    })
    expect(confirmed.ok).toBe(true)
    const probe = changed.requests.find((request) => request.url.includes('/projects?limit=1'))
    expect(probe?.headers.authorization).toBe(`Bearer ${token}`)
    expect(probe?.headers['x-api-key']).toBeUndefined()
  })

  it.each([
    {
      status: 401,
      body: { error: { code: 'unauthenticated' } },
      expected: 'reauth_required',
      clearsToken: true
    },
    {
      status: 403,
      body: { error: { code: 'insufficient_scope' } },
      expected: 'insufficient_scope',
      clearsToken: false
    },
    {
      status: 403,
      body: { error: { code: 'forbidden' } },
      expected: 'forbidden',
      clearsToken: false
    },
    {
      status: 404,
      body: { error: { code: 'not_found' } },
      expected: 'not_visible',
      clearsToken: false
    },
    {
      status: 409,
      body: { error: { code: 'conflict' } },
      expected: 'conflict',
      clearsToken: false
    },
    {
      status: 412,
      body: { error: { code: 'precondition_failed' } },
      expected: 'precondition_failed',
      clearsToken: false
    }
  ])('maps an API $status to $expected', async ({ status, body, expected, clearsToken }) => {
    const { store } = await trackStore()
    let verifyResponse = jsonResponse({ items: [] }, 200)
    const server = fakeMiotsuServer({ verify: () => verifyResponse })
    const service = new MiotsuConnectionService({
      store,
      discoveryTransport: server.transport,
      apiTransport: server.transport
    })
    expect((await service.connect({ baseUrl: TEST_MANIFEST_ORIGIN, token: testToken() })).ok).toBe(
      true
    )

    verifyResponse = jsonResponse(body, status)
    const verified = await service.verify()
    expect(verified.ok).toBe(false)
    if (!verified.ok) {
      expect(verified.error.code).toBe(expected)
      expect(verified.error.status).toBe(status)
    }

    const statusAfter = await service.status()
    expect(statusAfter.ok).toBe(true)
    if (statusAfter.ok) {
      expect(statusAfter.connections).toHaveLength(1)
      expect(statusAfter.connections[0].credentialPresent).toBe(!clearsToken)
    }
  })

  it('keeps the connection record and deletes the sealed copy when revocation fails', async () => {
    const { store } = await trackStore()
    const server = fakeMiotsuServer({
      revoke: () => jsonResponse({ error: { code: 'server_error' } }, 500)
    })
    const service = new MiotsuConnectionService({
      store,
      discoveryTransport: server.transport,
      apiTransport: server.transport
    })
    expect((await service.connect({ baseUrl: TEST_MANIFEST_ORIGIN, token: testToken() })).ok).toBe(
      true
    )

    const disconnected = await service.disconnect()
    expect(disconnected.ok).toBe(false)
    if (!disconnected.ok) {
      expect(disconnected.error.code).toBe('revocation_failed')
      expect(disconnected.error.message).toContain('may still be valid on the server')
      expect(disconnected.connectionKept).toBe(true)
      expect(disconnected.tokenDeleted).toBe(true)
    }

    const status = await service.status()
    expect(status.ok && status.connections).toHaveLength(1)
    expect(status.ok && status.connections[0].credentialPresent).toBe(false)
  })

  it('maps a network or TLS failure to a typed transport error and keeps the connection', async () => {
    const { store } = await trackStore()
    let failVerify = false
    const server = fakeMiotsuServer({
      verify: () => {
        if (failVerify) {
          throw Object.assign(new Error('self-signed certificate'), {
            code: 'DEPTH_ZERO_SELF_SIGNED_CERT'
          })
        }
        return jsonResponse({ items: [] }, 200)
      }
    })
    const service = new MiotsuConnectionService({
      store,
      discoveryTransport: server.transport,
      apiTransport: server.transport
    })
    expect((await service.connect({ baseUrl: TEST_MANIFEST_ORIGIN, token: testToken() })).ok).toBe(
      true
    )

    failVerify = true
    const verified = await service.verify()
    expect(verified.ok).toBe(false)
    if (!verified.ok) {
      expect(verified.error.code).toBe('transport')
      expect(verified.error.detail).toBe('tls_untrusted')
    }

    const status = await service.status()
    expect(status.ok && status.connections[0].credentialPresent).toBe(true)
  })

  it('never puts the token in a response, a log line or a file', async () => {
    const { store, directory } = await trackStore()
    const server = fakeMiotsuServer({})
    const service = new MiotsuConnectionService({
      store,
      discoveryTransport: server.transport,
      apiTransport: server.transport
    })
    const token = testToken()
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    const connected = await service.connect({ baseUrl: TEST_MANIFEST_ORIGIN, token })
    const status = await service.status()
    const verified = await service.verify()

    expect(JSON.stringify(connected)).not.toContain(token)
    expect(JSON.stringify(status)).not.toContain(token)
    expect(JSON.stringify(verified)).not.toContain(token)
    expect(log).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
    const files = await readTree(directory)
    expect(files.some((file) => file.text.includes(token))).toBe(false)
  })

  it('refuses to connect when the OS keychain is unavailable', async () => {
    const { store, directory } = await trackStore({
      kind: 'none',
      reason: 'no OS keychain is available'
    })
    const server = fakeMiotsuServer({})
    const service = new MiotsuConnectionService({
      store,
      discoveryTransport: server.transport,
      apiTransport: server.transport
    })

    const connected = await service.connect({ baseUrl: TEST_MANIFEST_ORIGIN, token: testToken() })
    expect(connected.ok).toBe(false)
    if (!connected.ok) {
      expect(connected.error.code).toBe('keychain_unavailable')
    }
    expect(server.requests).toHaveLength(0)
    expect(await readTree(directory)).toHaveLength(0)
    const status = await service.status()
    expect(status).toMatchObject({
      ok: true,
      credentialProtection: {
        kind: 'unavailable',
        code: 'keychain_unavailable',
        reason: 'no OS keychain is available'
      }
    })
  })
})

async function trackStore(
  sealing: SecretSealing = { kind: 'os-keychain' }
): Promise<Awaited<ReturnType<typeof temporaryCredentialStore>>> {
  const created = await temporaryCredentialStore(memorySecretStore(sealing))
  directories.push(created.directory)
  return created
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' }
  })
}
