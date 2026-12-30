import { expect, it } from 'vitest'
import type { WorkEntry } from './console-data.js'
import { leadQuestion } from './question-answers.js'

const asks = (text: string, ...prompts: string[]): string => {
  const entry: WorkEntry = {
    machineId: 'm1',
    id: 'item:1',
    kind: 'item',
    title: 'Customer sign-in',
    state: 'needs_you',
    cause: { kind: 'bot' },
    createdAt: 0,
    changedAt: 0,
    reportedAt: '2026-01-01T00:00:00Z',
    question: { id: 'q', text, parts: prompts.map((prompt) => ({ prompt, options: [] })) }
  }
  return leadQuestion(entry)
}

it('leads with the question, not with why the bot asks it', () => {
  expect(asks('It has no limit yet.', 'Should it wait?')).toBe('Should it wait?')
  expect(asks('Two things are open.', 'Which name?', 'Which day?')).toBe('Two things are open.')
  expect(asks('Which name?')).toBe('Which name?')
  expect(asks('')).toBe('Customer sign-in')
})
