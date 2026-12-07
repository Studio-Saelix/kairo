import { rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerMiotsuHandlers } from './miotsu-ipc'
import { MiotsuConnectionService } from '../../miotsu/credentials/miotsu-connection-service'
import {
  fakeMiotsuServer,
  temporaryCredentialStore,
  TEST_MANIFEST_ORIGIN,
  testToken
} from '../../miotsu/credentials/miotsu-credential-test-fixture'
import type { IpcHandleListener } from '../lazy-ipc-handle-group'

const directories: string[] = []

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true })))
})

describe('Miotsu IPC', () => {
  it('returns status metadata only and never the token', async () => {
    const { store, directory } = await temporaryCredentialStore()
    directories.push(directory)
    const server = fakeMiotsuServer({})
    const service = new MiotsuConnectionService({
      store,
      discoveryTransport: server.transport,
      apiTransport: server.transport
    })
    const handlers = new Map<string, IpcHandleListener>()
    registerMiotsuHandlers(
      { handle: (channel, listener) => handlers.set(channel, listener) },
      service
    )
    const token = testToken()

    const connected = await invoke(handlers, 'miotsu:connect', {
      baseUrl: TEST_MANIFEST_ORIGIN,
      token,
      account: 'work'
    })
    const status = await invoke(handlers, 'miotsu:status')
    const verified = await invoke(handlers, 'miotsu:verify')

    expect(JSON.stringify(connected)).not.toContain(token)
    expect(JSON.stringify(status)).not.toContain(token)
    expect(JSON.stringify(verified)).not.toContain(token)
    expect(connected).toMatchObject({ ok: true })
    expect(status).toMatchObject({ ok: true, credentialProtection: { kind: 'os-keychain' } })
    expect(verified).toMatchObject({ ok: true })

    // The renderer gets a bounded display prefix and no token or digest material.
    const payload = JSON.stringify({ connected, status, verified })
    const digest = createHash('sha256').update(token).digest('hex')
    expect(payload).not.toContain(digest)
    expect(payload).not.toMatch(/[a-f0-9]{64}/)
    expect(payload).not.toMatch(/token(Hash|Digest)/)
    expect(payload).not.toContain('"token":')
    expect(connected).toMatchObject({
      ok: true,
      status: { tokenPrefix: `${token.slice(0, 8)}…` }
    })
  })

  it('rejects a connect payload without a token', async () => {
    const { store, directory } = await temporaryCredentialStore()
    directories.push(directory)
    const service = new MiotsuConnectionService({ store })
    const handlers = new Map<string, IpcHandleListener>()
    registerMiotsuHandlers(
      { handle: (channel, listener) => handlers.set(channel, listener) },
      service
    )

    expect(
      await invoke(handlers, 'miotsu:connect', { baseUrl: TEST_MANIFEST_ORIGIN })
    ).toMatchObject({ ok: false, error: { code: 'invalid_request' } })
  })

  it('passes objective list, objective read and push status through the renderer surface', async () => {
    const { store, directory } = await temporaryCredentialStore()
    directories.push(directory)
    const handlers = new Map<string, IpcHandleListener>()
    const listObjectives = vi.fn(async () => ({
      ok: true as const,
      page: { items: [], nextCursor: null },
      connection: { installationId: 'i', apiOrigin: 'https://miotsu.example.test', account: 'work' }
    }))
    const readObjective = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'not_visible' as const, message: 'not found' }
    }))
    const pushStatus = vi.fn(async () => ({
      ok: true as const,
      status: {
        deliveryId: 'kairo-test',
        displayName: 'Studio',
        state: 'connected' as const,
        connection: null,
        message: null,
        cursor: 'c-1',
        lastEventAt: null,
        lastRegisteredAt: null,
        builds: [],
        received: []
      }
    }))
    registerMiotsuHandlers(
      { handle: (channel, listener) => handlers.set(channel, listener) },
      new MiotsuConnectionService({ store }),
      {
        listObjectives,
        readObjective,
        pushStatus,
        buildProjects: async () => []
      }
    )

    expect(
      await invoke(handlers, 'miotsu:objective:list', {
        account: 'work',
        limit: 5,
        includeClosed: true
      })
    ).toMatchObject({ ok: true, page: { items: [] } })
    expect(listObjectives).toHaveBeenCalledWith({
      account: 'work',
      limit: 5,
      includeClosed: true
    })

    expect(await invoke(handlers, 'miotsu:objective:read', { objective: 'obj-1' })).toMatchObject({
      ok: false,
      error: { code: 'not_visible' }
    })
    expect(readObjective).toHaveBeenCalledWith({ objective: 'obj-1' })

    expect(await invoke(handlers, 'miotsu:push:status')).toMatchObject({
      ok: true,
      status: { deliveryId: 'kairo-test', state: 'connected' }
    })
    expect(pushStatus).toHaveBeenCalledTimes(1)
  })
})

async function invoke(
  handlers: Map<string, IpcHandleListener>,
  channel: string,
  args?: unknown
): Promise<unknown> {
  const handler = handlers.get(channel)
  if (!handler) {
    throw new Error(`missing handler ${channel}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the Miotsu handlers ignore the Electron event, so a placeholder is enough.
  return handler({} as never, args)
}
