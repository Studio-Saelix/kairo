import http from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { MiotsuStoredConnection } from '../../../shared/miotsu/miotsu-credential-types'
import type {
  MiotsuPushReceivedObjective,
  MiotsuPushResetListResult,
  MiotsuPushResetReadResult
} from '../../../shared/miotsu/miotsu-push-types'
import { openMiotsuEventStream } from './miotsu-push-api'
import { MiotsuPushStore } from './miotsu-push-store'
import { MiotsuPushStreamClient } from './miotsu-objective-stream'

type Seen = { url: string; headers: http.IncomingHttpHeaders }

const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.()
  }
  vi.restoreAllMocks()
})

describe('Miotsu objective stream', () => {
  it('applies frames, ignores a duplicate live claim, always applies cancel and resumes from the cursor', async () => {
    const seen: Seen[] = []
    let connectionIndex = 0
    const stub = await startStub((request, response) => {
      seen.push({ url: request.url ?? '', headers: request.headers })
      connectionIndex += 1
      if (connectionIndex === 1) {
        stream(response, [
          frame({
            type: 'ready',
            cursor: 'c1',
            deliveryId: DELIVERY,
            serverNow: NOW,
            heartbeatMs: 5000,
            retentionSeconds: 604800
          }),
          frame({
            type: 'objective',
            cursor: 'c2',
            deliveryId: DELIVERY,
            objectiveId: 'obj-1',
            revision: 1,
            graphVersion: 'g-1',
            status: 'available',
            repository: 'acme/miotsu',
            baseBranch: 'main',
            issueRefs: [42]
          }),
          frame({
            type: 'objective',
            cursor: 'c3',
            deliveryId: DELIVERY,
            objectiveId: 'obj-1',
            revision: 1,
            graphVersion: 'g-1',
            status: 'claimed',
            repository: 'acme/miotsu',
            baseBranch: 'main',
            issueRefs: [42]
          }),
          frame({
            type: 'objective',
            cursor: 'c3',
            deliveryId: DELIVERY,
            objectiveId: 'obj-1',
            revision: 1,
            graphVersion: 'g-1',
            status: 'claimed',
            repository: 'acme/miotsu',
            baseBranch: 'main',
            issueRefs: [42]
          }),
          frame({
            type: 'cancel',
            cursor: 'c4',
            objectiveId: 'obj-1',
            revision: 2,
            cancelledAt: NOW
          })
        ])
        response.end()
        return
      }
      stream(response, [
        frame({
          type: 'ready',
          cursor: 'c4',
          deliveryId: DELIVERY,
          serverNow: NOW,
          heartbeatMs: 5000,
          retentionSeconds: 604800
        })
      ])
    })
    const { store, client } = await harness(stub.port, [])
    const put = vi.spyOn(store, 'putReceived')
    void client.start()

    await vi.waitFor(async () => {
      expect((await store.received(key(), 'obj-1'))?.status).toBe('cancelled')
    })
    const record = await store.received(key(), 'obj-1')
    expect(record).toMatchObject({ status: 'cancelled', revision: 2 })
    expect(put).toHaveBeenCalledTimes(3)
    await vi.waitFor(() => {
      expect(seen.length).toBeGreaterThanOrEqual(2)
    })
    expect(seen[1].headers['last-event-id']).toBe('c4')
    expect(await store.cursorFor(key())).toBe('c4')
    client.stop()
  })

  it('lists once on reset, keeps a missing non-terminal objective and drops a known terminal one', async () => {
    const stub = await startStub((_request, response) => {
      stream(response, [
        frame({
          type: 'ready',
          cursor: 'c1',
          deliveryId: DELIVERY,
          serverNow: NOW,
          heartbeatMs: 5000,
          retentionSeconds: 604800
        }),
        frame({ type: 'reset', cursor: 'c9', reason: 'cursor_expired', retentionSeconds: 604800 })
      ])
    })
    const seeded = [
      {
        objectiveId: 'obj-missing',
        revision: 3,
        status: 'stale' as const,
        graphVersion: 'g-3',
        target: null,
        repository: 'acme/miotsu',
        baseBranch: 'main',
        issueRefs: [43],
        source: 'stream' as const,
        receivedAt: NOW,
        cancelledAt: null
      },
      {
        objectiveId: 'obj-terminal-old',
        revision: 1,
        status: 'completed' as const,
        graphVersion: 'g-1',
        target: null,
        repository: 'acme/miotsu',
        baseBranch: 'main',
        issueRefs: [44],
        source: 'stream' as const,
        receivedAt: NOW,
        cancelledAt: null
      }
    ]
    const { store, client, listReset, readReset } = await harness(stub.port, seeded)
    void client.start()

    await vi.waitFor(() => {
      expect(listReset).toHaveBeenCalledTimes(1)
    })
    await vi.waitFor(async () => {
      expect(await store.received(key(), 'obj-missing')).not.toBeNull()
    })
    await vi.waitFor(async () => {
      expect(await store.received(key(), 'obj-terminal-old')).toBeNull()
    })
    expect(await store.received(key(), 'obj-missing')).toMatchObject({ status: 'stale' })
    expect(readReset).toHaveBeenCalledTimes(1)
    expect(listReset.mock.calls[0][0]).toMatchObject({ deliveryId: DELIVERY })
    expect(listReset.mock.calls[0][0].updatedSince).toMatch(/^2026-11-27T09:00:00\.000Z$/)
    client.stop()
  })

  it('does not reconnect after a final consumer_mismatch at open', async () => {
    let requests = 0
    const stub = await startStub((_request, response) => {
      requests += 1
      response.writeHead(403, { 'content-type': 'application/json' })
      response.end(
        JSON.stringify({ error: { code: 'forbidden', details: { reason: 'consumer_mismatch' } } })
      )
    })
    const health: string[] = []
    const { client } = await harness(stub.port, [], health)
    void client.start()

    await vi.waitFor(() => {
      expect(health).toContain('offline')
    })
    expect(requests).toBe(1)
    client.stop()
  })

  it('reconnects once without a cursor after invalid_cursor', async () => {
    const seen: Seen[] = []
    let requests = 0
    const stub = await startStub((request, response) => {
      requests += 1
      seen.push({ url: request.url ?? '', headers: request.headers })
      if (requests === 1) {
        response.writeHead(400, { 'content-type': 'application/json' })
        response.end(
          JSON.stringify({
            error: { code: 'invalid_request', details: { reason: 'invalid_cursor' } }
          })
        )
        return
      }
      stream(response, [
        frame({
          type: 'ready',
          cursor: 'c1',
          deliveryId: DELIVERY,
          serverNow: NOW,
          heartbeatMs: 5000,
          retentionSeconds: 604800
        })
      ])
    })
    const { client } = await harness(stub.port, [])
    void client.start()

    await vi.waitFor(() => {
      expect(requests).toBeGreaterThanOrEqual(2)
    })
    const second = new URL(seen[1].url, 'http://stub')
    expect(second.searchParams.get('cursor')).toBeNull()
    expect(seen[1].headers['last-event-id']).toBeUndefined()
    client.stop()
  })

  it('reconnects when two heartbeats are missed', async () => {
    let requests = 0
    const stub = await startStub((_request, response) => {
      requests += 1
      stream(response, [
        frame({
          type: 'ready',
          cursor: 'c1',
          deliveryId: DELIVERY,
          serverNow: NOW,
          heartbeatMs: 5000,
          retentionSeconds: 604800
        })
      ])
    })
    const health: string[] = []
    const { client } = await harness(stub.port, [], health, 40)
    void client.start()

    await vi.waitFor(() => {
      expect(health).toContain('connected')
    })
    await vi.waitFor(() => {
      expect(health).toContain('reconnecting')
    })
    expect(requests).toBeGreaterThanOrEqual(1)
    client.stop()
  })

  it('keeps the previous cursor when the reset list fails', async () => {
    let connectionIndex = 0
    const stub = await startStub((_request, response) => {
      connectionIndex += 1
      stream(
        response,
        connectionIndex === 1
          ? [
              frame({
                type: 'ready',
                cursor: 'c1',
                deliveryId: DELIVERY,
                serverNow: NOW,
                heartbeatMs: 5000,
                retentionSeconds: 604800
              }),
              frame({
                type: 'reset',
                cursor: 'c9',
                reason: 'cursor_expired',
                retentionSeconds: 604800
              })
            ]
          : [
              frame({
                type: 'ready',
                cursor: 'c-before',
                deliveryId: DELIVERY,
                serverNow: NOW,
                heartbeatMs: 5000,
                retentionSeconds: 604800
              })
            ]
      )
    })
    const listReset = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'transport' as const, message: 'down', retryable: true }
    }))
    const health: string[] = []
    const { store, client } = await harness(stub.port, [], health, undefined, {
      cursor: 'c-before',
      listReset,
      sleep: async () => undefined
    })
    void client.start()

    await vi.waitFor(() => {
      expect(listReset).toHaveBeenCalledTimes(2)
    })
    expect(await store.cursorFor(key())).toBe('c-before')
    expect(health).toContain('reconnecting')
    client.stop()
  })

  it('backs off exponentially across clean stream closes', async () => {
    const stub = await startStub((_request, response) => {
      stream(response, [
        frame({
          type: 'ready',
          cursor: 'c1',
          deliveryId: DELIVERY,
          serverNow: NOW,
          heartbeatMs: 5000,
          retentionSeconds: 604800
        })
      ])
      response.end()
    })
    const delays: number[] = []
    const { client } = await harness(stub.port, [], [], undefined, {
      sleep: async (ms) => {
        delays.push(ms)
      }
    })
    void client.start()

    await vi.waitFor(() => {
      expect(delays.length).toBeGreaterThanOrEqual(5)
    })
    expect(delays.slice(0, 5)).toEqual([500, 1000, 2000, 4000, 8000])
    client.stop()
  })

  it('ignores a frame without a matching SSE id and one addressed to another delivery', async () => {
    const stub = await startStub((_request, response) => {
      stream(response, [
        frame({
          type: 'ready',
          cursor: 'c1',
          deliveryId: DELIVERY,
          serverNow: NOW,
          heartbeatMs: 5000,
          retentionSeconds: 604800
        }),
        frame(
          {
            type: 'objective',
            cursor: 'c2',
            deliveryId: DELIVERY,
            objectiveId: 'obj-no-id',
            revision: 1,
            graphVersion: 'g-1',
            status: 'available',
            repository: 'acme/miotsu',
            baseBranch: 'main',
            issueRefs: [42]
          },
          null
        ),
        frame({
          type: 'objective',
          cursor: 'c3',
          deliveryId: 'kairo-other-delivery',
          objectiveId: 'obj-other-delivery',
          revision: 1,
          graphVersion: 'g-1',
          status: 'available',
          repository: 'acme/miotsu',
          baseBranch: 'main',
          issueRefs: [43]
        }),
        frame({
          type: 'objective',
          cursor: 'c4',
          deliveryId: DELIVERY,
          objectiveId: 'obj-ok',
          revision: 1,
          graphVersion: 'g-1',
          status: 'available',
          repository: 'acme/miotsu',
          baseBranch: 'main',
          issueRefs: [44]
        })
      ])
    })
    const { store, client } = await harness(stub.port, [])
    void client.start()

    await vi.waitFor(async () => {
      expect(await store.received(key(), 'obj-ok')).not.toBeNull()
    })
    expect(await store.received(key(), 'obj-no-id')).toBeNull()
    expect(await store.received(key(), 'obj-other-delivery')).toBeNull()
    client.stop()
  })

  it('treats a 401 at open as final and clears nothing else', async () => {
    let requests = 0
    const stub = await startStub((_request, response) => {
      requests += 1
      response.writeHead(401, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: { code: 'unauthenticated' } }))
    })
    const seeded = receivedRecord({ objectiveId: 'obj-kept', status: 'available' })
    const health: string[] = []
    const { store, client } = await harness(stub.port, [seeded], health, undefined, {
      cursor: 'c-before'
    })
    void client.start()

    await vi.waitFor(() => {
      expect(health).toContain('offline')
    })
    expect(requests).toBe(1)
    expect(await store.cursorFor(key())).toBe('c-before')
    expect(await store.received(key(), 'obj-kept')).not.toBeNull()
    client.stop()
  })

  it('does not reconnect after a repeated invalid_cursor', async () => {
    const seen: Seen[] = []
    const stub = await startStub((request, response) => {
      seen.push({ url: request.url ?? '', headers: request.headers })
      response.writeHead(400, { 'content-type': 'application/json' })
      response.end(
        JSON.stringify({
          error: { code: 'invalid_request', details: { reason: 'invalid_cursor' } }
        })
      )
    })
    const health: string[] = []
    const { client } = await harness(stub.port, [], health, undefined, { cursor: 'c-old' })
    void client.start()

    await vi.waitFor(() => {
      expect(health).toContain('offline')
    })
    expect(seen).toHaveLength(2)
    expect(new URL(seen[1].url, 'http://stub').searchParams.get('cursor')).toBeNull()
    expect(seen[1].headers['last-event-id']).toBeUndefined()
    client.stop()
  })
})

const NOW = '2026-12-04T09:00:00Z'
const NOW_MS = 1796374800000
const DELIVERY = 'kairo-test-delivery'

type HarnessOptions = {
  listReset?: Mock<
    (input: { deliveryId: string; updatedSince: string }) => Promise<MiotsuPushResetListResult>
  >
  readReset?: Mock<(objectiveId: string) => Promise<MiotsuPushResetReadResult>>
  cursor?: string
  sleep?: (ms: number) => Promise<void>
}

async function harness(
  port: number,
  seeded: Parameters<MiotsuPushStore['putReceived']>[1][],
  health: string[] = [],
  heartbeatTimeoutOverrideMs?: number,
  options: HarnessOptions = {}
) {
  const directory = await mkdtemp(join(tmpdir(), 'kairo-miotsu-push-'))
  const store = new MiotsuPushStore({ baseDirectory: directory })
  const key = `inst\u0000https://miotsu.example.test\u0000work`
  const connection = connectionFor(port)
  for (const record of seeded) {
    await store.putReceived(key, record)
  }
  if (options.cursor !== undefined) {
    await store.setCursor(key, options.cursor)
  }
  const listReset =
    options.listReset ??
    vi.fn(async (_input: { deliveryId: string; updatedSince: string }) => ({
      ok: true as const,
      page: {
        objectives: [
          {
            objectiveId: 'obj-listed',
            revision: 1,
            status: 'available' as const,
            graphVersion: 'g-9',
            repository: null,
            target: null
          }
        ],
        nextCursor: null
      }
    }))
  const readReset =
    options.readReset ??
    vi.fn(async () => ({
      ok: true as const,
      objective: {
        objectiveId: 'obj-missing',
        revision: 4,
        status: 'stale' as const,
        graphVersion: 'g-4',
        repository: null,
        target: null
      }
    }))
  const client = new MiotsuPushStreamClient({
    store,
    connection,
    deliveryId: DELIVERY,
    open: (input) =>
      openMiotsuEventStream(
        { connection, token: 'token' },
        { ...input, deliveryId: DELIVERY },
        fetchTransport
      ),
    listReset,
    readReset,
    onHealth: (value) => health.push(value.state),
    now: () => NOW_MS,
    random: () => 0,
    ...(options.sleep === undefined ? {} : { sleep: options.sleep }),
    ...(heartbeatTimeoutOverrideMs === undefined ? {} : { heartbeatTimeoutOverrideMs })
  })
  cleanups.push(async () => {
    client.stop()
    await client.finished()
    await rm(directory, { recursive: true, force: true })
  })
  return { store, client, listReset, readReset, connection }
}

function key(): string {
  return `inst\u0000https://miotsu.example.test\u0000work`
}

function connectionFor(port: number): MiotsuStoredConnection {
  return {
    version: 1,
    installationId: 'inst',
    apiOrigin: 'https://miotsu.example.test',
    account: 'work',
    apiBaseUrl: `http://127.0.0.1:${port}/api`,
    manifestOrigin: 'https://miotsu.example.test',
    webOrigin: 'https://miotsu.example.test',
    loopbackHttp: true,
    confirmedApiOrigin: false,
    authentication: { type: 'api-key', header: 'Authorization', scheme: 'Bearer' },
    pinnedAddresses: { '127.0.0.1': ['127.0.0.1'] },
    level: 3,
    scopes: [],
    projectIds: [],
    tokenPrefix: null,
    expiresAt: null,
    connectedAt: NOW,
    lastVerifiedAt: NOW,
    // SAFETY: the stream and reset fakes never read manifest fields.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stream and reset fakes never read manifest fields.
    manifest: {} as MiotsuStoredConnection['manifest']
  }
}

const fetchTransport = {
  request: (url: string, init: RequestInit): Promise<Response> => fetch(url, init)
}

async function startStub(
  handler: (request: http.IncomingMessage, response: http.ServerResponse) => void
): Promise<{ port: number }> {
  const server = http.createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      })
  )
  const address = server.address()
  if (address === null || typeof address === 'string') {
    throw new Error('stub server has no port')
  }
  return { port: address.port }
}

function stream(response: http.ServerResponse, frames: string[]): void {
  response.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache'
  })
  for (const item of frames) {
    response.write(item)
  }
}

function receivedRecord(
  overrides: Pick<MiotsuPushReceivedObjective, 'objectiveId' | 'status'>
): MiotsuPushReceivedObjective {
  return {
    objectiveId: overrides.objectiveId,
    revision: 1,
    status: overrides.status,
    graphVersion: 'g-1',
    target: null,
    repository: 'acme/miotsu',
    baseBranch: 'main',
    issueRefs: [42],
    source: 'stream',
    receivedAt: NOW,
    cancelledAt: null
  }
}

function frame(
  payload: Record<string, unknown>,
  id: string | null = String(payload.cursor)
): string {
  return `${id === null ? '' : `id: ${id}\n`}data: ${JSON.stringify(payload)}\n\n`
}
