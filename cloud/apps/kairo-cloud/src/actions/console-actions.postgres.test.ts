import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { CONSOLE_GROUP_FEATURES } from '@orca-cloud/connector-contract'
import { runConnectorMaintenance } from '../connector/connector-queue.js'
import { createLogger } from '../logger.js'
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

type Delivery = {
  deliveryId: string
  kind: string
  action: Record<string, unknown>
  expiresAt: number
}
type Shown = {
  id: string
  do: string
  target: string
  state: string
  reason: string | null
  machineId: string
}
type Answer = { action: Shown; answer?: Record<string, unknown>; error?: string }

const question = (undoable: boolean) => ({
  kind: 'item',
  id: 'item:one',
  cause: { kind: 'bot', id: 'ada' },
  title: 'Release',
  state: 'needs_you',
  createdAt: 1,
  changedAt: 1,
  question: {
    id: 'e7',
    text: '',
    ...(undoable ? { undoable: true } : {}),
    parts: [{ prompt: 'Release it?', options: ['Yes', 'No'] }]
  }
})

describe.skipIf(!databaseUrl)('console actions', () => {
  let world: TwoTeamsWorld
  let ada: Person
  let session: ConsoleSession
  let host: string
  let helloRev = 0

  const sayHello = async (features: readonly string[], token = host): Promise<number> => {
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
      bearer(token),
      'PUT'
    )
    expect(answer.status).toBe(200)
    return ((await answer.json()) as { helloRev: number }).helloRev
  }
  const report = async (records: readonly unknown[]): Promise<void> => {
    const answer = await world.sendJson(
      '/v1/connector/work',
      { v: 1, epoch: randomUUID(), seq: 0, leftOut: 0, removed: [], records },
      bearer(host),
      'PUT'
    )
    expect(answer.status).toBe(204)
  }
  const collect = async (): Promise<Delivery[]> => {
    const answer = await world.sendJson(
      '/v1/connector/poll',
      { v: 1, helloRev, holdMs: 0 },
      bearer(host)
    )
    expect(answer.status).toBe(200)
    return ((await answer.json()) as { deliveries: Delivery[] }).deliveries
  }
  const settle = async (
    deliveryId: string,
    result: unknown,
    token = host,
    rev = helloRev
  ): Promise<void> => {
    const answer = await world.sendJson(
      '/v1/connector/acks',
      { v: 1, helloRev: rev, acks: [{ deliveryId, step: 'done', result }] },
      bearer(token)
    )
    expect(answer.status).toBe(204)
  }
  const ask = (
    action: unknown,
    given: { requestId?: string; totp?: string; machineId?: string; csrf?: string } = {}
  ): Promise<Response> =>
    world.sendJson(
      '/admin/api/actions',
      {
        machineId: given.machineId ?? MACHINE,
        requestId: given.requestId ?? randomUUID(),
        action,
        totp: given.totp
      },
      { cookie: session.cookie, 'x-kairo-csrf': given.csrf ?? session.csrf, origin: ORIGIN }
    )
  const read = async (answer: Response): Promise<Answer> => (await answer.json()) as Answer
  const listed = async (): Promise<Shown[]> => {
    const answer = await world.request('/admin/api/actions', {
      headers: { cookie: session.cookie }
    })
    return ((await answer.json()) as { actions: Shown[] }).actions
  }
  /** The computer is away: a page doesn't wait for it, and what is asked is held. */
  const goAway = () =>
    world.db.query("UPDATE connector_hosts SET last_poll_at = now() - interval '1 hour'")
  /** What a host that is on does with an action, while the page waits. */
  const whileAsking = async (
    asked: Promise<Response>,
    result: unknown
  ): Promise<[Answer, Delivery]> => {
    let taken: Delivery | undefined
    for (let tries = 0; taken === undefined && tries < 200; tries += 1) {
      taken = (await collect())[0]
      await delay(5)
    }
    if (!taken) {
      throw new Error('the host was handed nothing')
    }
    await settle(taken.deliveryId, result)
    return [await read(await asked), taken]
  }

  beforeAll(async () => {
    world = await startTwoTeamsWorld(String(databaseUrl))
  }, 60_000)
  afterAll(async () => world.stop())

  beforeEach(async () => {
    await world.reset()
    ada = await world.addPerson('ada@cloud.test', 'Ada')
    session = await world.signInConsole(ada)
    host = (await world.connect(ada, await world.signInDesktop(ada), MACHINE)).token
    helloRev = await sayHello(Object.values(CONSOLE_GROUP_FEATURES))
    await collect()
  })

  it('hands an action to the computer and its answer to the page, and stores neither', async () => {
    const opened = {
      name: 'Review',
      instructions: SECRET_WORDS,
      schedule: null,
      timezone: 'UTC',
      version: 'v1'
    }
    const [answer, taken] = await whileAsking(ask({ do: 'automation.open', automationId: 'a1' }), {
      outcome: 'accepted',
      console: { automation: opened }
    })
    expect(taken).toMatchObject({
      kind: 'console_action',
      action: { do: 'automation.open', automationId: 'a1' }
    })
    expect(answer).toMatchObject({ action: { state: 'done' }, answer: { automation: opened } })
    const stored = await world.db.query('SELECT payload::text, result::text FROM deliveries')
    expect(JSON.stringify(stored.rows)).not.toContain(SECRET_WORDS)
    // A read isn't something that was done.
    expect(await listed()).toEqual([])
  })

  it('holds a message for a computer that is away, sealed until it is taken', async () => {
    await goAway()
    const sent = await read(await ask({ do: 'bot.message', botId: 'ada', text: SECRET_WORDS }))
    expect(sent.action.state).toBe('waiting')
    const held = await world.db.query(
      "SELECT payload::text, expires_at > now() + interval '23 hours' AS day FROM deliveries"
    )
    expect(String(held.rows[0]?.payload)).not.toContain(SECRET_WORDS)
    expect(held.rows[0]?.day).toBe(true)

    const [taken] = await collect()
    expect(taken?.action).toEqual({ do: 'bot.message', botId: 'ada', text: SECRET_WORDS })
    expect(await listed()).toMatchObject([{ state: 'sent' }])
    await settle(String(taken?.deliveryId), { outcome: 'accepted', console: {} })
    expect(await listed()).toMatchObject([{ do: 'bot.message', state: 'done' }])
    const after = await world.db.query("SELECT payload ? 'sealed' AS sealed FROM deliveries")
    expect(after.rows[0]?.sealed).toBe(false)
  })

  it('acts once for a press that is sent twice', async () => {
    await goAway()
    const requestId = randomUUID()
    const action = { do: 'bot.message', botId: 'ada', text: 'Hello' }
    const first = await read(await ask(action, { requestId }))
    const again = await read(await ask(action, { requestId }))
    expect(again.action.id).toBe(first.action.id)
    expect(await collect()).toHaveLength(1)
  })

  it('keeps only the newest pause that still waits, and the order of messages', async () => {
    await goAway()
    for (const paused of [true, false, true]) {
      await ask({ do: 'automation.pause', automationId: 'a1', paused })
    }
    await ask({ do: 'bot.message', botId: 'ada', text: 'one' })
    await ask({ do: 'bot.message', botId: 'ada', text: 'two' })
    const taken = await collect()
    expect(taken.map(({ action }) => action)).toEqual([
      { do: 'automation.pause', automationId: 'a1', paused: true },
      { do: 'bot.message', botId: 'ada', text: 'one' }
    ])
    const states = (await listed())
      .filter((row) => row.do === 'automation.pause')
      .map(({ state }) => state)
    expect(states.sort()).toEqual(['replaced', 'replaced', 'sent'])
  })

  it('lets a run expire after five minutes and never hands it out later', async () => {
    await goAway()
    await ask({ do: 'automation.run', automationId: 'a1' })
    const soon = await world.db.query(
      "SELECT expires_at < now() + interval '10 minutes' AS soon FROM deliveries"
    )
    expect(soon.rows[0]?.soon).toBe(true)
    await world.db.query("UPDATE deliveries SET expires_at = now() - interval '1 minute'")
    expect(await collect()).toEqual([])
    expect(await listed()).toMatchObject([{ do: 'automation.run', state: 'expired' }])
    await runConnectorMaintenance(
      world.db,
      createLogger('error', () => {})
    )
    expect(await listed()).toMatchObject([{ do: 'automation.run', state: 'expired' }])
  })

  it('refuses everything for a computer whose switch is off, and takes back what waits there', async () => {
    await goAway()
    await ask({ do: 'bot.message', botId: 'ada', text: 'Hello' })
    helloRev = await sayHello(['answer'])
    expect(await collect()).toEqual([])
    expect(await listed()).toMatchObject([{ state: 'refused', reason: 'switched_off' }])
    const refused = await ask({ do: 'automation.run', automationId: 'a1' })
    expect([refused.status, (await read(refused)).error]).toEqual([409, 'switched_off'])
  })

  it('drops what waits when the computer is revoked, and takes nothing more for it', async () => {
    await goAway()
    await ask({ do: 'bot.pause', botId: 'ada', paused: true })
    expect(
      (await world.consoleAction(ada, session, `/admin/api/machines/${MACHINE}/revoke`)).status
    ).toBe(200)
    expect(await listed()).toMatchObject([{ state: 'refused', reason: 'revoked' }])
    expect((await ask({ do: 'bot.pause', botId: 'ada', paused: true })).status).toBe(404)
  })

  it('asks for the code before a delete, and before an answer unless the question can be undone', async () => {
    await goAway()
    const remove = { do: 'automation.delete', automationId: 'a1' }
    expect(await read(await ask(remove))).toMatchObject({ error: 'step_up_required' })
    expect((await ask(remove, { totp: world.freshCode(ada) })).status).toBe(200)

    const answer = {
      do: 'question.answer',
      itemId: 'one',
      questionId: 'e7',
      answers: [{ options: [0] }]
    }
    await report([question(false)])
    expect(await read(await ask(answer))).toMatchObject({ error: 'step_up_required' })
    expect((await ask(answer, { totp: world.freshCode(ada) })).status).toBe(200)
    await report([question(true)])
    expect((await ask(answer)).status).toBe(200)
  })

  it('asks for the code before a merge, and for nothing else about a pull request', async () => {
    await goAway()
    const pull = { workId: 'item:one', url: 'https://github.com/studio/app/pull/1' }
    const merge = { do: 'pull.merge', ...pull, way: 'squash', commit: 'a'.repeat(40) }
    expect(await read(await ask(merge))).toMatchObject({ error: 'step_up_required' })
    expect((await ask(merge, { totp: world.freshCode(ada) })).status).toBe(200)
    expect((await ask({ do: 'pull.comment', ...pull, text: SECRET_WORDS })).status).toBe(200)
    const held = await world.db.query('SELECT payload::text FROM deliveries')
    expect(JSON.stringify(held.rows)).not.toContain(SECRET_WORDS)
    expect(await listed()).toMatchObject([{ target: 'item:one' }, { target: 'item:one' }])
  })

  it('takes only the groups that the computer has on', async () => {
    await goAway()
    const ready = {
      do: 'pull.ready',
      workId: 'item:one',
      url: 'https://github.com/studio/app/pull/1'
    }
    await ask(ready)
    await ask({ do: 'bot.message', botId: 'ada', text: 'Hello' })
    helloRev = await sayHello([CONSOLE_GROUP_FEATURES.bots])
    await goAway()
    expect(await read(await ask(ready))).toMatchObject({ error: 'switched_off' })
    expect((await collect()).map(({ action }) => action.do)).toEqual(['bot.message'])
    helloRev = await sayHello([CONSOLE_GROUP_FEATURES.pulls])
    await goAway()
    expect(await read(await ask({ do: 'bot.pause', botId: 'ada', paused: true }))).toMatchObject({
      error: 'switched_off'
    })
    expect((await ask(ready)).status).toBe(200)
  })

  it('spends no code on a question that has closed or changed', async () => {
    await report([question(false)])
    const totp = world.freshCode(ada)
    const answer = {
      do: 'question.answer',
      itemId: 'one',
      questionId: 'e6',
      answers: [{ options: [0] }]
    }
    expect(await read(await ask(answer, { totp }))).toMatchObject({ error: 'question_closed' })
    await goAway()
    expect((await ask({ do: 'automation.delete', automationId: 'a1' }, { totp })).status).toBe(200)
  })

  it('says why the computer refused, with what the automation says now, and keeps no words of it', async () => {
    const now = {
      name: 'Review',
      instructions: 'New',
      schedule: null,
      timezone: 'UTC',
      version: 'v2'
    }
    const edit = {
      do: 'automation.update',
      automationId: 'a1',
      version: 'v1',
      name: 'Review',
      instructions: 'Mine',
      timezone: 'UTC'
    }
    const [answer] = await whileAsking(ask(edit), {
      outcome: 'refused',
      reason: 'changed',
      console: { automation: now }
    })
    expect(answer).toMatchObject({
      action: { state: 'refused', reason: 'changed' },
      answer: { automation: now }
    })
    const [odd] = await whileAsking(ask({ do: 'automation.run', automationId: 'a1' }), {
      outcome: 'refused',
      reason: SECRET_WORDS,
      console: { message: 'Its project is gone.' }
    })
    expect(odd).toMatchObject({
      action: { reason: 'failed' },
      answer: { message: 'Its project is gone.' }
    })
    const stored = await world.db.query('SELECT result::text FROM deliveries')
    expect(JSON.stringify(stored.rows)).not.toContain(SECRET_WORDS)
  })

  it('refuses a request from another page, and an action it does not know', async () => {
    const message = { do: 'bot.message', botId: 'ada', text: 'Hello' }
    expect((await ask(message, { csrf: 'guessed' })).status).toBe(403)
    expect((await ask({ do: 'terminal.open' })).status).toBe(400)
    expect(await collect()).toEqual([])
  })

  it('writes who did what and how it ended to the audit log, without the text', async () => {
    const [answer] = await whileAsking(
      ask({ do: 'bot.message', botId: 'ada', text: SECRET_WORDS }),
      {
        outcome: 'accepted',
        console: {}
      }
    )
    expect(answer.action.state).toBe('done')
    const events = await world.db.query(
      "SELECT kind, detail::text FROM audit_events WHERE kind LIKE 'console_action%'"
    )
    expect(events.rows.map(({ kind }) => kind)).toEqual([
      'console_action.bot.message',
      'console_action_done.bot.message'
    ])
    expect(JSON.stringify(events.rows)).not.toContain(SECRET_WORDS)
  })

  it('lets no other team act on the computer, see its actions or answer for it', async () => {
    await goAway()
    await ask({ do: 'bot.message', botId: 'ada', text: SECRET_WORDS })
    const own = session
    const [taken] = await collect()
    const ben = await world.addPerson('ben@cloud.test', 'Ben')
    const benHost = (await world.connect(ben, await world.signInDesktop(ben), MACHINE)).token
    const benRev = await sayHello(Object.values(CONSOLE_GROUP_FEATURES), benHost)
    await settle(
      String(taken?.deliveryId),
      { outcome: 'refused', reason: 'failed', console: {} },
      benHost,
      benRev
    )
    session = await world.signInConsole(ben)
    expect(await listed()).toEqual([])
    expect(
      (await ask({ do: 'bot.message', botId: 'ada', text: 'x' }, { machineId: 'only-adas' })).status
    ).toBe(404)
    session = own
    expect(await listed()).toMatchObject([{ state: 'sent' }])
  })
})
