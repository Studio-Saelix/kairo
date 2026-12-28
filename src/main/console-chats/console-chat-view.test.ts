import { expect, it } from 'vitest'
import {
  CONSOLE_CHAT_LIMITS,
  ConsoleChatItemSchema,
  ConsoleChatStateSchema
} from '../../../cloud/packages/connector-contract/src/console-chat-messages'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  type StructuredAgentSessionState
} from '../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import { connectorAskerPrompt } from '../../shared/connector-asker-prompt'
import { storedConnectorAsker } from '../../shared/connector-message-asker'
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import { consoleChatView, type ConsoleChatFacts } from './console-chat-view'

const FACTS: ConsoleChatFacts = {
  chatId: 'chat-1',
  title: 'Home',
  chats: [],
  options: { rewind: { supported: true }, current: { model: 'opus' } }
}

const records = (...bodies: AgentJournalItemBody[]): AgentJournalRenderItem[] =>
  bodies.map((body, index) => ({
    itemId: `item-${index}`,
    sequence: index + 1,
    revision: 0,
    observedAt: 1_000 + index,
    body
  }))

const chatOf = (
  items: AgentJournalRenderItem[],
  more: Partial<StructuredAgentSessionState> = {}
): StructuredAgentSessionState => ({
  ...EMPTY_STRUCTURED_AGENT_SESSION,
  status: 'ready',
  epoch: 'epoch-1',
  items,
  ...more
})

const shown = (...bodies: AgentJournalItemBody[]) =>
  consoleChatView(chatOf(records(...bodies)), FACTS).items

const said = (
  role: 'user' | 'assistant',
  text: string,
  more: object = {}
): AgentJournalItemBody => ({
  kind: 'message',
  role,
  blocks: [{ type: 'text', text }],
  ...more
})

const SECRET = 'hunter2'
const kept = (head: string) => ({ head, byteLength: head.length, digest: 'd', truncated: false })

it('sends what was said, and of a step only its kind and a bare name', () => {
  const items = shown(
    said('user', 'Fix the login page'),
    said('assistant', 'On it.', { state: 'running' }),
    {
      kind: 'tool-call',
      name: 'Read',
      input: { file_path: `/home/me/${SECRET}/login.ts` },
      state: 'completed',
      output: kept(SECRET)
    },
    {
      kind: 'tool-call',
      name: 'Bash',
      input: { command: `echo ${SECRET}` },
      state: 'running'
    },
    {
      kind: 'diff',
      path: `/home/me/${SECRET}/login.ts`,
      patch: kept(`--- a\n+++ b\n+${SECRET}\n+two\n-old`)
    }
  )
  expect(items).toMatchObject([
    { kind: 'said', by: 'you', text: 'Fix the login page', back: true },
    { kind: 'said', by: 'bot', text: 'On it.', live: true },
    { kind: 'step', step: 'read', name: 'login.ts', state: 'done' },
    { kind: 'step', step: 'command', state: 'running' },
    { kind: 'step', step: 'edit', name: 'login.ts', added: 2, removed: 1 }
  ])
  expect(JSON.stringify(items)).not.toContain(SECRET)
  items.forEach((item) => ConsoleChatItemSchema.parse(item))
})

it('says who else wrote, in their own words and without Kairo’s notes', () => {
  const asker: ConnectorAsker = {
    userId: 'U1',
    name: 'Ann Park',
    role: 'owner',
    place: { kind: 'direct_message', id: 'D1' },
    text: 'Is <https://example.com|the page> up?',
    context: []
  }
  const items = shown(
    said('user', connectorAskerPrompt('slack', asker).text, {
      origin: 'connector',
      asker: storedConnectorAsker('slack', asker)
    }),
    said('user', 'You are nightly. Check everything.', {
      origin: 'automation-run',
      automationRun: {
        automation: { id: 'nightly', name: 'Nightly check' },
        run: { id: 'run-1' },
        instructionsLength: 10
      }
    })
  )
  expect(items[0]).toMatchObject({
    by: 'other',
    name: 'Ann Park',
    text: 'Is the page (https://example.com) up?'
  })
  expect(JSON.stringify(items)).not.toContain('Check everything')
  expect(items.every((item) => !('back' in item) || item.kind === 'said')).toBe(true)
})

it('keeps the newest items, and says that older ones stay on the computer', () => {
  const many = Array.from({ length: CONSOLE_CHAT_LIMITS.items + 5 }, (_, index) =>
    said('assistant', `Line ${index}`)
  )
  const { items, state } = consoleChatView(chatOf(records(...many)), FACTS)
  expect(items).toHaveLength(CONSOLE_CHAT_LIMITS.items)
  expect(items.at(-1)).toMatchObject({ text: `Line ${many.length - 1}` })
  expect(state.hasOlder).toBe(true)

  const long = Array.from({ length: 100 }, () => said('assistant', 'é"'.repeat(6_000)))
  const fits = consoleChatView(chatOf(records(...long)), FACTS).items
  expect(Buffer.byteLength(JSON.stringify(fits))).toBeLessThan(CONSOLE_CHAT_LIMITS.allBytes + 1_000)
  expect(fits.at(-1)?.id).toBe('item-99')
})

it('describes the chat: its model, its other chats, and none of a teammate’s', () => {
  const row = { lastActivityAt: 5, lastAsked: null, lastSaid: null, self: false, closed: false }
  const { state } = consoleChatView(chatOf([]), {
    ...FACTS,
    chats: [
      { ...row, id: 'chat-1', title: 'Home', home: true, homeOf: 'owner' },
      { ...row, id: 'chat-2', title: 'Notes', home: false },
      { ...row, id: 'chat-3', title: 'Theirs', home: true, homeOf: { accountId: 'other' } }
    ]
  })
  expect(ConsoleChatStateSchema.parse(state)).toMatchObject({
    chatId: 'chat-1',
    model: 'opus',
    goesBack: true,
    turn: null,
    chats: [{ id: 'chat-1' }, { id: 'chat-2' }]
  })
})

it('offers no way back where the chat’s agent has none', () => {
  const items = consoleChatView(chatOf(records(said('user', 'Hello'))), {
    ...FACTS,
    options: { rewind: { supported: false, reason: 'unsupported' }, current: {} }
  }).items
  expect(items[0]).not.toHaveProperty('back')
})

it('says that a turn was stopped where it ended, not where it began', () => {
  const turn = (userItemId: string, state: 'interrupted' | 'completed'): AgentJournalItemBody => ({
    kind: 'turn',
    turnId: `turn-${userItemId}`,
    state,
    userItemId,
    completedAt: 9_000
  })
  const read = { kind: 'tool-call', name: 'Read', input: {}, state: 'completed' } as const
  const items = shown(
    said('user', 'First'),
    turn('item-0', 'interrupted'),
    read,
    said('user', 'Second'),
    turn('item-3', 'interrupted'),
    read
  )
  expect(items.map(({ id }) => id)).toEqual([
    'item-0',
    'item-2',
    'item-1',
    'item-3',
    'item-5',
    'item-4'
  ])
  expect(items[2]).toMatchObject({ note: 'stopped', at: 9_000 })
})
