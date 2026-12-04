import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MiotsuStoredConnection } from '../../../shared/miotsu/miotsu-credential-types'
import { parseDiscoveryManifestJson } from '../../../shared/saelix-connect/discovery-manifest'
import { MiotsuPushService } from './miotsu-push-service'
import { listMiotsuResetObjectives } from './miotsu-push-api'
import { MiotsuPushStore, miotsuPushConnectionKey } from './miotsu-push-store'

async function registerOk() {
  return {
    ok: true as const,
    record: {
      deliveryId: 'kairo-test',
      principalId: 'user-7',
      displayName: 'Studio',
      bots: [],
      features: ['objectives.push.v1'],
      lastSeenAt: '2026-12-04T09:00:00Z',
      lastCursor: 'c-9',
      registeredAt: '2026-12-04T08:00:00Z'
    }
  }
}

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

  it('reopens after a final stream error following a successful registration', async () => {
    const { connection, store, directory } = await harness(true)
    directories.push(directory)
    const open = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'forbidden' as const, message: 'consumer mismatch' },
      final: true,
      retryWithoutCursor: false
    }))
    const service = new MiotsuPushService({
      credentialStore: {
        listConnections: async () => [connection],
        readToken: async () => 'secret-token'
      },
      pushStore: store,
      getBots: () => [],
      getMachineName: () => 'Studio',
      api: { register: registerOk, open }
    })

    await service.refresh()
    await vi.waitFor(() => {
      expect(open).toHaveBeenCalledTimes(1)
    })
    await vi.waitFor(async () => {
      expect((await service.status()).state).toBe('offline')
    })
    await service.refresh({ installationId: connection.installationId })
    await vi.waitFor(() => {
      expect(open).toHaveBeenCalledTimes(2)
    })
    service.stop()
  })

  it('runs a queued refresh and never opens a stream for a removed connection', async () => {
    const { connection, store, directory } = await harness(true)
    directories.push(directory)
    let connections: MiotsuStoredConnection[] = [connection]
    let resolveRegister: (value: Awaited<ReturnType<typeof registerOk>>) => void = () => undefined
    const register = vi.fn(
      () =>
        new Promise<Awaited<ReturnType<typeof registerOk>>>((resolve) => {
          resolveRegister = resolve
        })
    )
    const listConnections = vi.fn(async () => connections)
    const open = vi.fn()
    const service = new MiotsuPushService({
      credentialStore: { listConnections, readToken: async () => 'secret-token' },
      pushStore: store,
      getBots: () => [],
      getMachineName: () => 'Studio',
      api: { register, open }
    })

    const first = service.refresh()
    await vi.waitFor(() => {
      expect(register).toHaveBeenCalledTimes(1)
    })
    connections = []
    const queued = service.refresh()
    resolveRegister(await registerOk())
    await Promise.all([first, queued])

    expect(open).not.toHaveBeenCalled()
    expect(listConnections.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(await service.status()).toMatchObject({ state: 'disabled' })
    service.stop()
  })

  it('does not register or stream when more than one connection matches', async () => {
    const { connection, store, directory } = await harness(true)
    directories.push(directory)
    const second: MiotsuStoredConnection = {
      ...connection,
      installationId: 'installation-2',
      account: 'personal'
    }
    const register = vi.fn()
    const open = vi.fn()
    const service = new MiotsuPushService({
      credentialStore: {
        listConnections: async () => [connection, second],
        readToken: async () => 'secret-token'
      },
      pushStore: store,
      getBots: () => [],
      getMachineName: () => 'Studio',
      api: { register, open }
    })

    await service.refresh()
    expect(register).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
    const status = await service.status()
    expect(status.state).toBe('unavailable')
    expect(status.message).toContain('work')
    expect(status.message).toContain('personal')
    expect(status.message).toContain('https://miotsu.example.test')
  })

  it('copies the target from a reset list objective', async () => {
    const { connection, directory } = await harness(true)
    directories.push(directory)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the checked-in objective fixture is valid JSON.
    const objective = JSON.parse(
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
          'objective.json'
        ),
        'utf8'
      )
    ) as Record<string, unknown>
    objective.status = 'available'
    objective.target = 'bot:b_ec'
    objective.deliveryId = 'kairo-test'
    const transport = {
      async request() {
        return new Response(JSON.stringify({ items: [objective], nextCursor: null }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      }
    }

    const result = await listMiotsuResetObjectives(
      { connection, token: 'secret-token', transport },
      { deliveryId: 'kairo-test', updatedSince: '2026-11-27T09:00:00Z' }
    )
    expect(result.ok && result.page.objectives[0].target).toBe('bot:b_ec')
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
