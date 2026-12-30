import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeTestBot } from '../../shared/bots/core/bot.test-fixture'
import { ConsoleBotSchema } from '../../../cloud/packages/connector-contract/src/console-action-messages'
import { localBotHomeFilesystem } from '../bots/workspaces/bot-home'
import SyncDatabase from '../sqlite/sync-database'
import { ensureKeptWaitingAsks } from '../bots/items/bot-item-waiting-ask-keep'
import { migrateBotItems } from '../bots/items/bot-items-schema'
import { BotItemsStore } from '../bots/items/bot-items-store'
import type { ConsoleOutcome } from '../lib/console-action-outcome'
import { runBotAction, type BotAction } from './console-bot-actions'
import { answerQuestion, type QuestionAnswer } from './console-question-answer'

const notifications = { needsPermission: true, taskComplete: false, couldNotFinish: true }
const AGENT = { kind: 'bot', botId: 'ada', chatId: 'chat' } as const

let home: string
const rpc = vi.fn<(method: string, params: unknown) => Promise<ConsoleOutcome>>()
const send = vi.fn(async (): Promise<ConsoleOutcome> => ({ ok: true }))

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'kairo-console-bot-'))
  writeFileSync(join(home, 'SOUL.md'), 'Reviews code.')
  rpc.mockReset().mockResolvedValue({ ok: true })
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

const act = (action: BotAction): Promise<ConsoleOutcome> =>
  runBotAction(
    {
      rpc,
      bot: (botId) =>
        botId === 'ada' ? makeTestBot({ id: 'ada', name: 'Ada', notifications }) : undefined,
      homeFolder: () => home,
      files: localBotHomeFilesystem,
      send
    },
    action
  )
const open = async () => {
  const opened = await act({ do: 'bot.open', botId: 'ada' })
  return ConsoleBotSchema.parse(opened.answer?.bot)
}

it('sends a message as its owner, and pauses through Kairo’s own update', async () => {
  await act({ do: 'bot.message', botId: 'ada', text: 'Hello' })
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'ada' }),
    expect.objectContaining({ text: 'Hello' })
  )
  await act({ do: 'bot.pause', botId: 'ada', paused: true })
  expect(rpc).toHaveBeenCalledWith('bots.update', { botId: 'ada', updates: { paused: true } })
  expect(await act({ do: 'bot.pause', botId: 'gone', paused: true })).toEqual({
    ok: false,
    reason: 'not_found'
  })
})

it('saves what a bot is for, unless the bot changed it meanwhile', async () => {
  const { purpose } = await open()
  expect(purpose.text).toBe('Reviews code.')
  const edit = { do: 'bot.update', botId: 'ada' } as const
  await act({ ...edit, name: 'Ada L', purpose: { ...purpose, text: 'Reviews docs.' } })
  expect(readFileSync(join(home, 'SOUL.md'), 'utf8')).toBe('Reviews docs.')
  expect(rpc).toHaveBeenCalledWith('bots.update', { botId: 'ada', updates: { name: 'Ada L' } })

  rpc.mockClear()
  const late = await act({ ...edit, name: 'Other', purpose: { ...purpose, text: 'Mine' } })
  expect(late).toMatchObject({
    ok: false,
    reason: 'changed',
    answer: { bot: { purpose: { text: 'Reviews docs.' } } }
  })
  expect(readFileSync(join(home, 'SOUL.md'), 'utf8')).toBe('Reviews docs.')
  expect(rpc).not.toHaveBeenCalled()
})

function asking() {
  const db = new SyncDatabase(':memory:')
  migrateBotItems(db)
  ensureKeptWaitingAsks(db)
  const store = new BotItemsStore(db, false)
  const { uid } = store.add(
    {
      ownerBotId: 'ada',
      chatId: 'chat',
      source: { kind: 'home', title: null },
      title: 'Ship it',
      status: 'working',
      links: []
    },
    AGENT,
    1
  )
  const ask = (prompt: string): string => {
    const questions = [{ prompt, options: [{ label: 'Yes' }, { label: 'No' }] }]
    store.set(uid, { status: 'needs_you', ask: { questions } }, AGENT, 1)
    return `e${store.get(uid)?.questionEvent}`
  }
  const changed = vi.fn()
  const answer = (questionId: string, answers: QuestionAnswer['answers'], deliveryId = 'd1') =>
    answerQuestion(
      {
        items: {
          get: async (id) => store.get(id),
          events: async (...args) => store.events(...args),
          ownerComment: async (...args) => store.ownerComment(...args)
        },
        hasBot: (botId) => botId === 'ada',
        changed
      },
      { do: 'question.answer', itemId: uid, questionId, answers },
      deliveryId
    )
  return { store, uid, ask, answer, changed }
}

it('answers the question the page showed, as the owner', async () => {
  const { store, uid, ask, answer, changed } = asking()
  const asked = ask('Merge it?')
  expect(await answer(asked, [{ options: [1] }])).toEqual({ ok: true })
  const comment = store.events(uid, 0, 50).findLast((event) => event.kind === 'commented')
  expect(comment).toMatchObject({ actor: { kind: 'owner' }, data: { text: 'No', answers: asked } })
  expect(store.get(uid)?.status).toBe('working')
  expect(changed).toHaveBeenCalledTimes(1)
  store.dispose()
})

it('refuses an answer to a question already answered, or replaced by another', async () => {
  const { store, uid, ask, answer, changed } = asking()
  const first = ask('Merge it?')
  const second = ask('Release it?')
  const closed = { ok: false, reason: 'question_closed' }
  expect(await answer(first, [{ options: [0] }])).toEqual(closed)
  store.ownerComment(uid, 'Yes', { kind: 'owner' }, [], 2)
  expect(await answer(second, [{ options: [0] }])).toEqual(closed)
  expect(changed).not.toHaveBeenCalled()
  store.dispose()
})

it('refuses an answer the question doesn’t take', async () => {
  const { store, ask, answer } = asking()
  const asked = ask('Merge it?')
  for (const answers of [
    [{ options: [5] }],
    [{ options: [0, 1] }],
    [{ options: [0] }, { options: [0] }]
  ]) {
    expect(await answer(asked, answers)).toMatchObject({ ok: false, reason: 'invalid' })
  }
  expect(await answer(asked, [{ options: [], text: 'Only after lunch' }])).toEqual({ ok: true })
  store.dispose()
})
