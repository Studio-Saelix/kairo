import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  CONSOLE_CHAT_BEAT_MS,
  ConsoleChatUpdateSchema,
  type ConsoleChatUpdate
} from '../../../cloud/packages/connector-contract/src/console-chat-messages'
import type { AgentSessionSubscribeEvent } from '../../shared/agent-session/agent-session-wire'
import { requestConnector } from '../connector-cloud/connector-cloud-request'
import { ConsoleChatWatch, type FollowedChat } from './console-chat-watch'

const WATCH = '11111111-1111-4111-8111-111111111111'
const PACE = 600

const words = (itemId: string, text: string, sequence: number) => ({
  itemId,
  sequence,
  revision: 0,
  observedAt: 1,
  body: {
    kind: 'message' as const,
    role: 'assistant' as const,
    blocks: [{ type: 'text' as const, text }]
  }
})
const snapshot = (sessionId: string, text: string): AgentSessionSubscribeEvent => ({
  type: 'snapshot',
  sessionId,
  fence: 1,
  page: {
    sessionId,
    epoch: `epoch-${sessionId}`,
    direction: 'tail',
    items: [words('one', text, 1)],
    removedItemIds: [],
    submissions: [],
    window: {
      oldest: { epoch: `epoch-${sessionId}`, sequence: 1 },
      newest: { epoch: `epoch-${sessionId}`, sequence: 1 },
      nextCursor: { epoch: `epoch-${sessionId}`, sequence: 1 }
    },
    hasOlder: false,
    hasNewer: false
  }
})

function rig() {
  const updates: ConsoleChatUpdate[] = []
  const state: {
    account: string | null
    allowed: boolean
    /** Statuses for the next updates; an object is the answer. Watching once empty. */
    answers: (number | object)[]
    chat: FollowedChat | null
    emit: (event: AgentSessionSubscribeEvent) => void
    followed: string[]
    stopped: number
  } = {
    account: 'a',
    allowed: true,
    answers: [],
    chat: { sessionId: 's1', facts: facts() },
    emit: () => {},
    followed: [],
    stopped: 0
  }
  const fetchImpl: typeof fetch = async (_url, init) => {
    updates.push(ConsoleChatUpdateSchema.parse(JSON.parse(String(init?.body))))
    const answer = state.answers.shift() ?? {}
    return typeof answer === 'number'
      ? new Response(null, { status: answer })
      : Response.json({ watching: true, ...answer })
  }
  const watch = new ConsoleChatWatch({
    watchId: WATCH,
    account: 'a',
    cloud: () => ({
      signedInAccount: () => state.account,
      call: (path, body, schema) =>
        requestConnector({ fetchImpl, url: `https://cloud.test${path}`, body }, schema)
    }),
    allowed: () => state.allowed,
    chat: async () => state.chat,
    follow: async (sessionId, emit) => {
      state.followed.push(sessionId)
      state.emit = emit
      emit(snapshot(sessionId, 'Hello'))
      return () => {
        state.stopped += 1
      }
    },
    onStopped: vi.fn()
  })
  return { state, updates, watch, done: watch.run() }
}
const facts = () => ({ chatId: 'chat', title: 'Home', chats: [], options: null })
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

it('sends everything once, then what changed, and says that it is still there', async () => {
  const { state, updates, watch } = rig()
  await pass(0)
  expect(updates).toMatchObject([
    {
      watchId: WATCH,
      seq: 0,
      order: ['one'],
      items: [{ text: 'Hello' }],
      state: { chatId: 'chat' }
    }
  ])

  state.emit(snapshot('s1', 'Hello there'))
  await pass(PACE)
  expect(updates[1]).toMatchObject({ seq: 1, items: [{ text: 'Hello there' }] })
  expect(updates[1]).not.toHaveProperty('state')
  expect(updates[1]).not.toHaveProperty('order')

  await pass(PACE + CONSOLE_CHAT_BEAT_MS)
  expect(updates[2]).toEqual({ v: 1, watchId: WATCH, seq: 2, items: [] })
  watch.stop()
  await pass(PACE)
})

it('stops once nobody looks, and leaves the chat', async () => {
  const { state, updates, done } = rig()
  state.answers = [{ watching: false }]
  await pass(0)
  await done
  expect(updates).toHaveLength(1)
  expect(state.stopped).toBe(1)
})

it('starts over after the cloud lost its place or an update was lost', async () => {
  const { state, updates, watch } = rig()
  state.answers = [{ whole: true }, 503]
  await pass(0)
  await pass(PACE)
  expect(updates).toHaveLength(2)
  await pass(3_000)
  expect(updates.map(({ seq, items }) => [seq, items.length])).toEqual([
    [0, 1],
    [0, 1],
    [0, 1]
  ])
  watch.stop()
  await pass(PACE)
})

it('says why it ends when the switch goes off or the chat is gone', async () => {
  const off = rig()
  await pass(0)
  off.state.allowed = false
  await pass(PACE + CONSOLE_CHAT_BEAT_MS)
  await off.done
  expect(off.updates.at(-1)).toMatchObject({ ended: 'switched_off', items: [] })

  const gone = rig()
  await pass(0)
  gone.state.chat = null
  await pass(PACE + CONSOLE_CHAT_BEAT_MS)
  await gone.done
  expect(gone.updates.at(-1)).toMatchObject({ ended: 'gone' })
})

it('follows a chat on to its next session, and sends nothing for another account', async () => {
  const { state, updates, done } = rig()
  await pass(0)
  state.chat = { sessionId: 's2', facts: facts() }
  await pass(PACE + CONSOLE_CHAT_BEAT_MS)
  expect(state.followed).toEqual(['s1', 's2'])
  expect(updates.at(-1)).toMatchObject({ state: { epoch: 'epoch-s2' } })
  state.account = 'b'
  const before = updates.length
  await pass(PACE + CONSOLE_CHAT_BEAT_MS)
  await done
  expect(updates).toHaveLength(before)
})
