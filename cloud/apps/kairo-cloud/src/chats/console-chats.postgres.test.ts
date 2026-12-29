import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  CONNECTOR_CHAT_PATH,
  CONSOLE_CHAT_FEATURE,
  CONSOLE_GROUP_FEATURES,
  type ConsoleChatState
} from '@orca-cloud/connector-contract'
import { ORIGIN } from '../teams/two-teams-config.js'
import {
  bearer,
  startTwoTeamsWorld,
  type ConsoleSession,
  type Person,
  type TwoTeamsWorld
} from '../teams/two-teams-fixture.js'

const databaseUrl = process.env.TEST_DATABASE_URL
const MACHINE = 'studio'
const SECRET_WORDS = 'nobody-may-store-this'
const FEATURES = [...Object.values(CONSOLE_GROUP_FEATURES), CONSOLE_CHAT_FEATURE]

const state: ConsoleChatState = {
  chatId: 'chat',
  title: 'Home',
  epoch: 'e1',
  turn: null,
  goesBack: true,
  model: null,
  context: null,
  workers: [],
  queued: [],
  chats: [],
  hasOlder: false
}
const said = (id: string, text: string) => ({ kind: 'said', id, at: 1, by: 'bot', text })

/** What a page hears, event by event. */
function pageOf(answer: Response) {
  const reader = answer.body!.pipeThrough(new TextDecoderStream()).getReader()
  let text = ''
  let read = 0
  const events = () =>
    text.split('\n\n').flatMap((block) => {
      const event = /^event: (.*)$/m.exec(block)?.[1]
      const data = /^data: (.*)$/m.exec(block)?.[1]
      return event === undefined || data === undefined ? [] : [{ event, data }]
    })
  void (async () => {
    for (;;) {
      const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }))
      if (done) {
        return
      }
      text += value
    }
  })()
  return {
    next: async (): Promise<{ event: string; data: string }> => {
      for (let tries = 0; tries < 400; tries += 1) {
        const found = events()[read]
        if (found) {
          read += 1
          return found
        }
        await delay(5)
      }
      throw new Error(`nothing after ${text}`)
    },
    close: () => reader.cancel()
  }
}

describe.skipIf(!databaseUrl)('console chats', () => {
  let world: TwoTeamsWorld
  let ada: Person
  let session: ConsoleSession
  let host: string
  let helloRev = 0

  const sayHello = async (features: readonly string[]): Promise<void> => {
    const answer = await world.sendJson(
      '/v1/connector/hello',
      {
        v: 1,
        contract: 1,
        hostName: 'Studio',
        platform: 'linux',
        runtime: 'serve',
        orcaVersion: '1.0.0',
        promptKinds: [],
        features,
        sources: []
      },
      bearer(host),
      'PUT'
    )
    helloRev = ((await answer.json()) as { helloRev: number }).helloRev
  }
  const collect = async () => {
    const answer = await world.sendJson(
      '/v1/connector/poll',
      { v: 1, helloRev, holdMs: 0 },
      bearer(host)
    )
    const { deliveries } = (await answer.json()) as {
      deliveries: { deliveryId: string; action: { do: string; watchId: string } }[]
    }
    return deliveries
  }
  /** The host is handed the page's ask, and takes or refuses it. */
  const asked = async (result: unknown = { outcome: 'accepted', console: {} }): Promise<string> => {
    for (let tries = 0; tries < 200; tries += 1) {
      const [delivery] = await collect()
      if (delivery) {
        await world.sendJson(
          '/v1/connector/acks',
          { v: 1, helloRev, acks: [{ deliveryId: delivery.deliveryId, step: 'done', result }] },
          bearer(host)
        )
        expect(delivery.action.do).toBe('chat.open')
        return delivery.action.watchId
      }
      await delay(5)
    }
    throw new Error('the host was asked nothing')
  }
  const send = async (update: object, token = host) => {
    const answer = await world.sendJson(
      CONNECTOR_CHAT_PATH,
      { v: 1, items: [], ...update },
      bearer(token)
    )
    expect(answer.status).toBe(200)
    return (await answer.json()) as { watching: boolean; whole?: true }
  }
  const openPage = async (query = `machine=${MACHINE}&bot=ada`, cookie = session.cookie) =>
    pageOf(await world.request(`/admin/api/chat?${query}`, { headers: { cookie } }))

  beforeAll(async () => {
    world = await startTwoTeamsWorld(String(databaseUrl))
  }, 60_000)
  afterAll(async () => world.stop())
  beforeEach(async () => {
    await world.reset()
    ada = await world.addPerson('ada@cloud.test', 'Ada')
    session = await world.signInConsole(ada)
    host = (await world.connect(ada, await world.signInDesktop(ada), MACHINE)).token
    await sayHello(FEATURES)
    await collect()
  })

  it('passes a chat to the pages that have it open, and stores none of it', async () => {
    const page = await openPage()
    expect(await page.next()).toEqual({ event: 'status', data: 'asking' })
    const watchId = await asked()
    expect(
      await send({ watchId, seq: 0, state, order: ['a'], items: [said('a', SECRET_WORDS)] })
    ).toEqual({ watching: true })
    expect(await page.next()).toEqual({ event: 'status', data: 'live' })
    expect(JSON.parse((await page.next()).data)).toMatchObject({
      whole: true,
      state: { chatId: 'chat' },
      items: [{ text: SECRET_WORDS }]
    })
    await send({ watchId, seq: 1, order: ['a', 'b'], items: [said('b', 'More')] })
    expect(JSON.parse((await page.next()).data)).toEqual({
      order: ['a', 'b'],
      items: [said('b', 'More')]
    })

    // A second page shares it, and gets all there is at once.
    const second = await openPage()
    expect(await second.next()).toEqual({ event: 'status', data: 'live' })
    expect(JSON.parse((await second.next()).data).order).toEqual(['a', 'b'])
    expect(await collect()).toEqual([])

    const { rows } = await world.db.query(
      `SELECT string_agg(t::text, '') AS all FROM (
         SELECT to_jsonb(d) AS t FROM deliveries d UNION ALL SELECT to_jsonb(a) FROM audit_events a) x`
    )
    expect(rows[0]?.all).toContain('chat.open')
    expect(rows[0]?.all).not.toContain(SECRET_WORDS)

    await page.close()
    await second.close()
    await delay(20)
    expect(await send({ watchId, seq: 2 })).toEqual({ watching: false })
  })

  it('starts over when an update is missing', async () => {
    const page = await openPage()
    const watchId = await asked()
    expect(await send({ watchId, seq: 4, items: [said('z', 'Late')] })).toEqual({
      watching: true,
      whole: true
    })
    await send({ watchId, seq: 0, state, order: [] })
    expect(await send({ watchId, seq: 2 })).toEqual({ watching: true, whole: true })
    await page.close()
  })

  it('takes a chat only from the computer that was asked', async () => {
    const page = await openPage()
    const watchId = await asked()
    const other = (await world.connect(ada, await world.signInDesktop(ada), 'laptop')).token
    const lin = await world.addPerson('lin@cloud.test', 'Lin')
    const theirs = (await world.connect(lin, await world.signInDesktop(lin), MACHINE)).token
    for (const token of [other, theirs]) {
      expect(await send({ watchId, seq: 0, state, order: [] }, token)).toEqual({ watching: false })
    }
    const linPage = await openPage(undefined, (await world.signInConsole(lin)).cookie)
    expect((await linPage.next()).data).not.toBe('live')
    await page.close()
    await linPage.close()
  })

  it('says why there is no chat', async () => {
    const expectStatus = async (status: string, query?: string) => {
      const page = await openPage(query)
      expect(await page.next()).toEqual({ event: 'status', data: status })
      await page.close()
    }
    await expectStatus('gone', 'machine=nowhere&bot=ada')
    await sayHello(Object.values(CONSOLE_GROUP_FEATURES))
    await expectStatus('too_old')
    await sayHello([])
    await expectStatus('switched_off')
    await world.db.query("UPDATE connector_hosts SET last_poll_at = now() - interval '1 hour'")
    await expectStatus('away')
    expect((await world.request('/admin/api/chat?machine=studio&bot=ada')).status).toBe(401)
  })

  it('ends when the computer refuses it or stops', async () => {
    const refused = await openPage()
    await refused.next()
    await asked({ outcome: 'refused', reason: 'not_found', console: {} })
    expect(await refused.next()).toEqual({ event: 'status', data: 'gone' })

    const stopped = await openPage()
    await stopped.next()
    const watchId = await asked()
    expect(await send({ watchId, seq: 0, ended: 'switched_off' })).toEqual({ watching: false })
    expect(await stopped.next()).toEqual({ event: 'status', data: 'switched_off' })
  })

  it('asks for a code only where going back restores files, and never opens a chat as an action', async () => {
    const ask = async (action: object) => {
      const answer = await world.sendJson(
        '/admin/api/actions',
        { machineId: MACHINE, requestId: randomUUID(), action },
        { cookie: session.cookie, 'x-kairo-csrf': session.csrf, origin: ORIGIN }
      )
      return [answer.status, await answer.json()] as const
    }
    const back = { do: 'chat.back', botId: 'ada', chatId: 'chat', itemId: 'a', epoch: 'e1' }
    expect((await ask({ ...back, files: 'v1' }))[1]).toMatchObject({ error: 'step_up_required' })
    await world.db.query("UPDATE connector_hosts SET last_poll_at = now() - interval '1 hour'")
    expect(await ask(back)).toMatchObject([200, { action: { do: 'chat.back', target: 'ada' } }])
    expect((await ask({ do: 'chat.open', botId: 'ada', watchId: randomUUID() }))[0]).toBe(400)
  })
})
