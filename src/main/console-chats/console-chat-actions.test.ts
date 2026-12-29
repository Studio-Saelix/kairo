import { beforeEach, expect, it, vi } from 'vitest'
import { ConsoleChatFilesSchema } from '../../../cloud/packages/connector-contract/src/console-chat-messages'
import { makeTestBot } from '../../shared/bots/core/bot.test-fixture'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { runChatAction, type ChatAction } from './console-chat-actions'

const calls = {
  cancel: vi.fn(),
  queuedMessageSend: vi.fn(),
  queuedMessageDelete: vi.fn(),
  rewind: vi.fn(),
  listRestoreForRewind: vi.fn()
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the actions under test call only these.
const host = {
  mutations: { cancel: calls.cancel, rewind: calls.rewind },
  queued: {
    queuedMessageSend: calls.queuedMessageSend,
    queuedMessageDelete: calls.queuedMessageDelete
  },
  listRestoreForRewind: calls.listRestoreForRewind,
  deps: { store: { getConversation: () => ({ currentFence: 3 }) } }
} as unknown as StructuredAgentSessionHost
const open = vi.fn(async () => ({ ok: true as const }))
const row = {
  id: 'chat',
  title: 'Home',
  lastActivityAt: 1,
  lastAsked: null,
  lastSaid: null,
  home: true,
  self: false,
  closed: false
}

const act = (action: ChatAction) =>
  runChatAction(
    {
      bot: (botId) => (botId === 'ada' ? makeTestBot({ id: 'ada' }) : undefined),
      rows: { open: async (_bot, chatId) => (chatId === 'chat' ? { row, sessionId: 's1' } : null) },
      watches: { open },
      host: async () => host
    },
    action
  )
const at = { botId: 'ada', chatId: 'chat' } as const
const back = { do: 'chat.back', ...at, itemId: 'item', epoch: 'e1' } as const
const refusedFor = (rewindReason: string) => ({
  ok: false,
  refusal: { code: 'agent_session_operation_invalid', message: 'x', rewindReason }
})

beforeEach(() => {
  Object.values(calls).forEach((call) => call.mockReset())
  calls.rewind.mockResolvedValue({ ok: true, value: { itemId: 'item', epoch: 'e2' } })
})

it('stops only the turn the page showed', async () => {
  calls.cancel.mockResolvedValueOnce({ ok: true, value: { turnId: 't1', cancelled: true } })
  expect(await act({ do: 'chat.stop', ...at, turnId: 't1' })).toEqual({ ok: true })
  expect(calls.cancel).toHaveBeenCalledWith(
    { callerKey: 'trusted-local:connector:s1' },
    {
      turnId: 't1',
      envelope: expect.objectContaining({ sessionId: 's1', expectedRuntimeFence: 3 })
    }
  )
  calls.cancel.mockResolvedValueOnce({ ok: true, value: { turnId: 't1', cancelled: false } })
  expect(await act({ do: 'chat.stop', ...at, turnId: 't1' })).toMatchObject({
    reason: 'not_running'
  })
})

it('reads a waiting message now, or takes it back', async () => {
  const queued = { do: 'chat.queued', ...at, messageId: 'm1' } as const
  calls.queuedMessageSend.mockResolvedValue({ ok: true, value: {} })
  expect(await act({ ...queued, now: true })).toEqual({ ok: true })
  calls.queuedMessageDelete.mockResolvedValue({
    ok: true,
    value: { deleted: false, messageId: 'm1', disposition: 'dispatched' }
  })
  expect(await act({ ...queued, now: false })).toMatchObject({ reason: 'changed' })
})

it('goes back without the files unless they were listed first', async () => {
  expect(await act(back)).toEqual({ ok: true })
  expect(calls.listRestoreForRewind).not.toHaveBeenCalled()
  expect(calls.rewind.mock.calls[0]?.[1]).not.toHaveProperty('restoreFiles')

  calls.listRestoreForRewind.mockResolvedValue({
    ok: true,
    changes: [{ path: 'a.ts', change: 'restore' }]
  })
  const listed = await act({ do: 'chatfiles.open', ...at, itemId: 'item' })
  const { version, total } = ConsoleChatFilesSchema.parse(listed.answer?.files)
  expect(total).toBe(1)
  expect(await act({ ...back, files: version })).toEqual({ ok: true })
  expect(calls.rewind.mock.calls[1]?.[1]).toMatchObject({ restoreFiles: true })

  // Another file changed since: nothing happens, and the page gets the new list.
  calls.listRestoreForRewind.mockResolvedValue({
    ok: true,
    changes: [
      { path: 'a.ts', change: 'restore' },
      { path: 'b.ts', change: 'remove' }
    ]
  })
  expect(await act({ ...back, files: version })).toMatchObject({
    reason: 'changed',
    answer: { files: { total: 2 } }
  })
  expect(calls.rewind).toHaveBeenCalledTimes(2)
})

it('says why it can’t go back, and when the files stayed', async () => {
  for (const [why, reason] of [
    ['busy', 'busy'],
    ['stale-epoch', 'changed'],
    ['unsupported', 'unsupported'],
    ['outcome-unknown', 'failed']
  ]) {
    calls.rewind.mockResolvedValueOnce(refusedFor(String(why)))
    expect(await act(back)).toMatchObject({ ok: false, reason })
  }
  calls.rewind.mockResolvedValueOnce({
    ok: true,
    value: { itemId: 'item', epoch: 'e2', filesRestored: false }
  })
  expect((await act(back)).answer?.message).toContain('its files could not')
})

it('acts on none of a chat it doesn’t show', async () => {
  for (const asked of [
    { ...back, chatId: 'theirs' },
    { ...back, botId: 'gone' }
  ]) {
    expect(await act(asked)).toEqual({ ok: false, reason: 'not_found' })
  }
  expect(calls.rewind).not.toHaveBeenCalled()
})
