import { describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { MiotsuStoredConnection } from '../../../shared/miotsu/miotsu-credential-types'
import type { Bot } from '../../../shared/bot-types'
import type { MiotsuApiTransport } from '../credentials/miotsu-api-client'
import { openMiotsuEventStream, registerMiotsuConsumer } from './miotsu-push-api'
import { miotsuPushBotRoster } from './miotsu-push-service'
import { MiotsuPushStore } from './miotsu-push-store'

const CONNECTION: Pick<
  MiotsuStoredConnection,
  'apiBaseUrl' | 'pinnedAddresses' | 'authentication'
> = {
  apiBaseUrl: 'https://miotsu.example.test/api/integrations/saelix-connect/v1',
  pinnedAddresses: { 'miotsu.example.test': ['203.0.113.10'] },
  authentication: { type: 'api-key', header: 'Authorization', scheme: 'Bearer' }
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the API code only reads the three connection fields above.
const ACCESS = { connection: CONNECTION as MiotsuStoredConnection, token: 'secret-token' }

describe('Miotsu delivery registration', () => {
  it('posts the delivery identity, bot roster, cursor and feature, never a principal or token', async () => {
    const seen: { url: string; body: unknown; headers: Record<string, string> }[] = []
    const transport: MiotsuApiTransport = {
      async request(url, init) {
        seen.push({
          url,
          body: init.body === undefined ? null : JSON.parse(String(init.body)),
          headers: Object.fromEntries(new Headers(init.headers).entries())
        })
        return json({
          deliveryId: 'kairo-test',
          principalId: 'user-7',
          displayName: 'Studio',
          bots: [{ id: 'b_ec', name: 'EC' }],
          features: ['objectives.push.v1'],
          lastSeenAt: '2026-12-04T09:00:00Z',
          lastCursor: 'c-9',
          registeredAt: '2026-12-04T08:00:00Z'
        })
      }
    }

    const result = await registerMiotsuConsumer(
      ACCESS,
      {
        deliveryId: 'kairo-test',
        displayName: 'Studio',
        bots: [{ id: 'b_ec', name: 'EC', agent: 'codex' }],
        features: ['objectives.push.v1'],
        cursor: 'c-9'
      },
      transport
    )

    expect(result).toMatchObject({ ok: true, record: { deliveryId: 'kairo-test' } })
    expect(seen[0].url).toBe(
      'https://miotsu.example.test/api/integrations/saelix-connect/v1/objectives/consumers'
    )
    expect(seen[0].body).toEqual({
      deliveryId: 'kairo-test',
      displayName: 'Studio',
      bots: [{ id: 'b_ec', name: 'EC', agent: 'codex' }],
      features: ['objectives.push.v1'],
      cursor: 'c-9'
    })
    expect(JSON.stringify(seen[0].body)).not.toContain('principal')
    expect(seen[0].headers.authorization).toBe('Bearer secret-token')
    expect(seen[0].url).not.toContain('secret-token')
  })
})

describe('Miotsu event stream open', () => {
  it('uses the pinned origin, Last-Event-ID and the declared auth header', async () => {
    const seen: { url: string; headers: Record<string, string> }[] = []
    const transport = {
      async request(url: string, init: RequestInit) {
        seen.push({
          url,
          headers: Object.fromEntries(new Headers(init.headers).entries())
        })
        return new Response('data: {}\n\n', {
          status: 200,
          headers: { 'content-type': 'text/event-stream; charset=utf-8' }
        })
      }
    }

    const result = await openMiotsuEventStream(
      ACCESS,
      { cursor: 'c-9', signal: new AbortController().signal, deliveryId: 'kairo-test' },
      transport
    )

    expect(result.ok).toBe(true)
    const url = new URL(seen[0].url)
    expect(url.searchParams.get('delivery')).toBe('kairo-test')
    expect(url.searchParams.get('cursor')).toBe('c-9')
    expect(seen[0].headers.accept).toBe('text/event-stream')
    expect(seen[0].headers['last-event-id']).toBe('c-9')
    expect(seen[0].headers.authorization).toBe('Bearer secret-token')
    expect(seen[0].url).not.toContain('secret-token')
  })

  it('classifies final, invalid-cursor and redirect outcomes', async () => {
    const final = await openFor(403, {
      error: { code: 'forbidden', details: { reason: 'consumer_mismatch' } }
    })
    expect(final).toMatchObject({
      ok: false,
      final: true,
      retryWithoutCursor: false,
      error: { status: 403, detail: 'consumer_mismatch' }
    })

    const invalid = await openFor(400, {
      error: { code: 'invalid_request', details: { reason: 'invalid_cursor' } }
    })
    expect(invalid).toMatchObject({ ok: false, final: false, retryWithoutCursor: true })

    const redirect = await openFor(302, null)
    expect(redirect).toMatchObject({ ok: false, final: true, error: { code: 'redirect_rejected' } })
  })
})

describe('Miotsu push store', () => {
  it('keeps one stable delivery id and its cursor across store instances', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'kairo-miotsu-push-store-'))
    try {
      const first = new MiotsuPushStore({ baseDirectory: directory })
      const deliveryId = await first.deliveryId()
      await first.setCursor('connection', 'c-1')
      const second = new MiotsuPushStore({ baseDirectory: directory })
      expect(await second.deliveryId()).toBe(deliveryId)
      expect(await second.cursorFor('connection')).toBe('c-1')
      expect(deliveryId).toMatch(/^kairo-[0-9a-f-]{36}$/u)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('publishes bot ids and display names, never more than the schema allows', () => {
    const bots: Pick<Bot, 'id' | 'name' | 'agent'>[] = Array.from({ length: 55 }, (_, index) => ({
      id: `b_${index}`,
      name: `Bot ${index}`,
      agent: index % 2 === 0 ? 'codex' : 'claude'
    }))
    const roster = miotsuPushBotRoster(bots)
    expect(roster).toHaveLength(50)
    expect(roster[0]).toEqual({ id: 'b_0', name: 'Bot 0', agent: 'codex' })
    expect(roster[1]).toEqual({ id: 'b_1', name: 'Bot 1', agent: 'claude' })
  })
})

async function openFor(status: number, body: unknown) {
  const transport = {
    async request() {
      return status >= 300 && status < 400
        ? new Response(null, { status, headers: { location: 'https://elsewhere.test' } })
        : new Response(body === null ? null : JSON.stringify(body), {
            status,
            headers: { 'content-type': 'application/json' }
          })
    }
  }
  return openMiotsuEventStream(
    ACCESS,
    { cursor: null, signal: new AbortController().signal, deliveryId: 'kairo-test' },
    transport
  )
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' }
  })
}
