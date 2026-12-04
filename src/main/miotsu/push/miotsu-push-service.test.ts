import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MiotsuStoredConnection } from '../../../shared/miotsu/miotsu-credential-types'
import { parseDiscoveryManifestJson } from '../../../shared/saelix-connect/discovery-manifest'
import { MiotsuPushService } from './miotsu-push-service'
import { MiotsuPushStore, miotsuPushConnectionKey } from './miotsu-push-store'

const directories: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })))
})

describe('Miotsu push service', () => {
  it('registers the stable delivery, safe display name, bot roster and cursor before streaming', async () => {
    const { connection, store, directory } = await harness(true)
    directories.push(directory)
    const register = vi.fn(async (_access: unknown, registration: { deliveryId: string }) => ({
      ok: true as const,
      record: {
        deliveryId: registration.deliveryId,
        principalId: 'user-7',
        displayName: 'Kairo desktop',
        bots: [],
        features: ['objectives.push.v1'],
        lastSeenAt: '2026-12-04T09:00:00Z',
        lastCursor: 'c-9',
        registeredAt: '2026-12-04T08:00:00Z'
      }
    }))
    const service = new MiotsuPushService({
      credentialStore: {
        listConnections: async () => [connection],
        readToken: async () => 'secret-token'
      },
      pushStore: store,
      getBots: () => [
        { id: 'b_ec', name: 'EC', agent: 'codex' },
        { id: 'b_qg', name: 'QG', agent: 'opencode' }
      ],
      getMachineName: () => '198.51.100.20',
      api: {
        register,
        open: async () => ({
          ok: false,
          error: { code: 'transport', message: 'down', retryable: true },
          final: true,
          retryWithoutCursor: false
        }),
        listReset: async () => ({ ok: true, page: { objectives: [], nextCursor: null } }),
        readReset: async () => ({
          ok: false,
          error: { code: 'not_visible', message: 'gone' }
        })
      }
    })

    await service.refresh()
    const deliveryId = await store.deliveryId()
    expect(register).toHaveBeenCalledTimes(1)
    expect(register.mock.calls[0][1]).toEqual({
      deliveryId,
      displayName: 'Kairo desktop',
      bots: [
        { id: 'b_ec', name: 'EC', agent: 'codex' },
        { id: 'b_qg', name: 'QG', agent: 'opencode' }
      ],
      features: ['objectives.push.v1'],
      cursor: 'c-9'
    })
    const status = await service.status()
    expect(status).toMatchObject({
      deliveryId,
      displayName: 'Kairo desktop',
      state: 'offline',
      connection: { account: 'work' }
    })
    service.stop()
  })

  it('does not register when the manifest lacks objectives.push', async () => {
    const { connection, store, directory } = await harness(false)
    directories.push(directory)
    const register = vi.fn()
    const service = new MiotsuPushService({
      credentialStore: {
        listConnections: async () => [connection],
        readToken: async () => 'secret-token'
      },
      pushStore: store,
      getBots: () => [],
      getMachineName: () => 'Studio',
      api: { register }
    })

    await service.refresh()
    expect(register).not.toHaveBeenCalled()
    expect(await service.status()).toMatchObject({
      state: 'unavailable',
      message: 'This Miotsu instance does not advertise objectives.push.'
    })
  })
})

async function harness(withPush: boolean) {
  const directory = await mkdtemp(join(tmpdir(), 'kairo-miotsu-push-service-'))
  const store = new MiotsuPushStore({ baseDirectory: directory })
  const manifestValue: Record<string, unknown> = JSON.parse(
    readFileSync(
      join(
        import.meta.dirname,
        '..',
        '..',
        '..',
        'shared',
        'saelix-connect',
        '__fixtures__',
        'valid',
        'discovery-manifest.json'
      ),
      'utf8'
    )
  )
  manifestValue.profiles = [
    { id: 'planning', version: '1' },
    { id: 'execution', version: '1' }
  ]
  const capabilities: unknown[] = Array.isArray(manifestValue.capabilities)
    ? [...manifestValue.capabilities]
    : []
  capabilities.push(
    { name: 'objectives.delegate', version: 1, tier: 'core' },
    { name: 'objectives.claim', version: 1, tier: 'core' }
  )
  if (withPush) {
    capabilities.push({ name: 'objectives.push', version: 1, tier: 'core' })
  }
  manifestValue.capabilities = capabilities
  const parsed = parseDiscoveryManifestJson(JSON.stringify(manifestValue), {
    manifestOrigin: 'https://miotsu.example.test'
  })
  if (!parsed.ok) {
    throw new Error(JSON.stringify(parsed.failures))
  }
  const connection: MiotsuStoredConnection = {
    version: 1,
    installationId: 'installation-1',
    apiOrigin: 'https://miotsu.example.test',
    account: 'work',
    apiBaseUrl: 'https://miotsu.example.test/api/integrations/saelix-connect/v1',
    manifestOrigin: 'https://miotsu.example.test',
    webOrigin: 'https://miotsu.example.test',
    loopbackHttp: false,
    confirmedApiOrigin: false,
    authentication: { type: 'api-key', header: 'Authorization', scheme: 'Bearer' },
    pinnedAddresses: { 'miotsu.example.test': ['203.0.113.10'] },
    level: 3,
    scopes: ['objectives:read', 'objectives:claim', 'objectives:status'],
    projectIds: [],
    tokenPrefix: null,
    expiresAt: null,
    connectedAt: '2026-12-04T08:00:00Z',
    lastVerifiedAt: '2026-12-04T08:05:00Z',
    manifest: parsed.manifest
  }
  await store.setCursor(miotsuPushConnectionKey(connection), 'c-9')
  return { connection, store, directory }
}
