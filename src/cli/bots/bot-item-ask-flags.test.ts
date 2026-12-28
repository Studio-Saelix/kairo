import { expect, it } from 'vitest'
import { parseArgs } from '../arguments/args'
import { BOT_ITEM_ASK_BOOLEAN_FLAGS, BOT_ITEM_COMMAND_SPECS } from '../specs/bot-items'
import { botItemAskFromFlags } from './bot-item-ask-flags'

const PATH = ['bot', 'item', 'set']
const ask = (...given: string[]) => {
  const rawArgs = [...PATH, 'i1', ...given]
  const { flags } = parseArgs(rawArgs, [PATH], BOT_ITEM_COMMAND_SPECS)
  return botItemAskFromFlags({ flags, rawArgs }, BOT_ITEM_ASK_BOOLEAN_FLAGS)
}

it('marks only the question that --undoable follows', () => {
  const first = ['--ask', 'Which name?', '--option', 'Atlas', '--option', 'Beacon', '--undoable']
  expect(ask(...first, '--ask', 'Send it?', '--option', 'Yes', '--option', 'No')).toEqual({
    questions: [
      { prompt: 'Which name?', options: [{ label: 'Atlas' }, { label: 'Beacon' }], undoable: true },
      { prompt: 'Send it?', options: [{ label: 'Yes' }, { label: 'No' }] }
    ]
  })
})

it('refuses --undoable with no question, or with a value', () => {
  expect(() => ask('--undoable')).toThrow('--undoable goes after the --ask it belongs to.')
  expect(() => ask('--ask', 'Send it?', '--option', 'Yes', '--undoable=false')).toThrow(
    '--undoable takes no value.'
  )
})
