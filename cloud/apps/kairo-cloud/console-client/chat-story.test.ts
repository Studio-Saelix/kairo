import type {
  ConsoleChatItem,
  ConsoleChatState,
  ConsoleChatWorker
} from '@orca-cloud/connector-contract'
import { expect, it } from 'vitest'
import {
  activityRows,
  chatBlocks,
  doingNow,
  formatTook,
  shapeOf,
  tookOf,
  turnRuns,
  type Step
} from './chat-story.js'
import { mergeChat } from './console-chats.js'

const step = (id: string, more: Partial<Step> = {}): Step => ({
  id,
  at: 1_000,
  kind: 'step',
  step: 'read',
  name: `${id}.ts`,
  state: 'done',
  ...more
})
const said = (id: string, by: 'you' | 'bot', text: string, more: object = {}): ConsoleChatItem => ({
  id,
  at: 1_000,
  kind: 'said',
  by,
  text,
  ...more
})
const worker = (id: string, state: ConsoleChatWorker['state']): ConsoleChatWorker => ({
  id,
  name: `Worker ${id}`,
  state
})

const STATE: ConsoleChatState = {
  chatId: 'chat-1',
  title: 'Home',
  epoch: 'epoch-1',
  turn: { id: 'turn-1', startedAt: 1_000 },
  goesBack: true,
  model: null,
  context: null,
  workers: [],
  queued: [],
  chats: [],
  hasOlder: false
}

it('folds the steps between two things it said, and leaves its workers’ steps to Activity', () => {
  const blocks = chatBlocks([
    said('a', 'you', 'Go on'),
    step('b'),
    step('c', { worker: 'w' }),
    step('d'),
    said('e', 'bot', 'Done')
  ])
  expect(
    blocks.map((block) =>
      block.kind === 'steps' ? block.steps.map(({ id }) => id) : block.item.id
    )
  ).toEqual(['a', ['b', 'd'], 'e'])
})

it('says what the bot does now, and with how many workers', () => {
  const items = [
    said('a', 'you', 'Go on'),
    step('b', { state: 'running' }),
    step('c', { worker: 'w', state: 'running' })
  ]
  const workers = [worker('w', 'working'), worker('x', 'done')]
  expect(doingNow({ items, state: { ...STATE, workers } })).toBe('Reading b.ts, with 1 worker')
  expect(doingNow({ items, state: { ...STATE, turn: null } })).toBeNull()
  expect(shapeOf(items)).toBe('searching')
  expect(shapeOf([said('d', 'bot', 'So', { live: true })])).toBe('composing')
  expect(turnRuns(items).map(({ names }) => names)).toEqual([['b.ts']])
})

it('gives each worker a line of its own, and takes it back in once the worker is done', () => {
  const rows = activityRows(
    [
      said('a', 'you', 'Split it up\nand more'),
      step('b', { step: 'worker', name: undefined }),
      step('c', { worker: 'one' }),
      step('d', { worker: 'two', state: 'running' }),
      said('e', 'bot', 'One is done.')
    ],
    [],
    [worker('one', 'done'), worker('two', 'working')]
  )
  expect(rows.map(({ lane, joins }) => [lane, joins])).toEqual([
    [0, []],
    [0, []],
    [1, []],
    [2, []],
    [0, [1]]
  ])
  expect(rows[0]).toMatchObject({ heading: 'Split it up', words: 'read your message' })
  expect(rows[3]).toMatchObject({
    who: 'Worker two',
    words: 'is reading',
    chip: 'd.ts',
    isRunning: true
  })
})

it('offers the way back on the last thing before a message, and keeps what was set aside in its place', () => {
  const kept = [
    said('a', 'you', 'First'),
    said('b', 'bot', 'Fine'),
    said('c', 'you', 'Second', { back: true })
  ]
  expect(activityRows(kept, [], []).map(({ backTo }) => backTo)).toEqual([
    undefined,
    'c',
    undefined
  ])

  const aside = [{ afterId: 'b', items: [said('c', 'you', 'Second'), step('d')] }]
  const rows = activityRows([kept[0]!, kept[1]!, said('x', 'you', 'Instead')], aside, [])
  expect(rows.map(({ id, isAside }) => [id, isAside])).toEqual([
    ['a', false],
    ['b', false],
    ['c', true],
    ['d', true],
    ['x', false]
  ])
})

it('says how long steps took only where the computer told', () => {
  expect(tookOf([step('a', { endedAt: 2_200 }), step('b', { state: 'running' })], 4_000)).toBe(
    4_200
  )
  expect(tookOf([step('a')], 4_000)).toBeNull()
  expect([1_200, 48_400, 185_000].map(formatTook)).toEqual(['1.2s', '48s', '3m 05s'])
})

it('changes only what an update names, and starts over from a whole one', () => {
  const held = { state: STATE, items: [said('a', 'you', 'Hi'), said('b', 'bot', 'He')] }
  const grown = mergeChat(held, { items: [said('b', 'bot', 'Hello')] })
  expect(grown.items).toEqual([held.items[0], said('b', 'bot', 'Hello')])
  expect(mergeChat(grown, { order: ['a'], items: [] }).items.map(({ id }) => id)).toEqual(['a'])
  expect(
    mergeChat(grown, { whole: true, order: ['a', 'c'], items: [step('c')] }).items.map(
      ({ id }) => id
    )
  ).toEqual(['c'])
})
