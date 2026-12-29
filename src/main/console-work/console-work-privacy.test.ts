import { expect, it } from 'vitest'
import type { BotItem } from '../../shared/bots/items/bot-items'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { readConsoleDispatch } from './console-work-orchestration'
import { consoleItemRecord, fittingConsoleRecords } from './console-work-records'

function item(overrides: Partial<BotItem> = {}): BotItem {
  return {
    uid: 'u1',
    number: 7,
    owner: { botId: 'b1', name: 'Feature Agent' },
    title: 'Usage page',
    description: 'SECRET description',
    doneMeans: 'SECRET criteria',
    status: 'needs_you',
    chat: { id: 'c1', kind: 'home', title: 'SECRET chat' },
    madeBy: { botId: 'b2', name: 'Coordinator', chatId: 'c2' },
    question: {
      eventId: 'e1',
      text: 'Which guide?',
      gist: 'Which guide?',
      decisions: [
        {
          question: 'Pick a name',
          replies: [
            { label: 'Starter guide', recommended: false },
            { label: 'First steps', detail: 'SECRET detail', recommended: true }
          ]
        }
      ]
    },
    closeNote: 'SECRET note',
    wait: null,
    links: [
      {
        kind: 'dispatch',
        ref: 'd1',
        latest: null,
        title: 'SECRET prompt line',
        state: 'working',
        host: null,
        startedAt: 1,
        settledAt: null,
        report: { subject: 'SECRET subject', body: 'SECRET report' },
        pr: null
      },
      { kind: 'file', ref: '/SECRET/path' },
      { kind: 'url', ref: 'https://SECRET.example' }
    ],
    version: 1,
    lastEventId: 'e1',
    othersLastEventId: 'e1',
    snoozedUntil: null,
    lastActivityAt: 5,
    createdAt: 1,
    updatedAt: 5,
    closedAt: null,
    ...overrides
  }
}

it('sends an item without its description, reports, files or prompt-made titles', () => {
  const record = consoleItemRecord(
    item(),
    () => ({ title: null, issue: null }),
    (known) => known
  )
  expect(JSON.stringify(record)).not.toContain('SECRET')
  expect(record).toMatchObject({
    title: 'Usage page',
    state: 'needs_you',
    handedBy: 'Coordinator',
    steps: [{ state: 'working' }],
    question: {
      text: 'Which guide?',
      parts: [{ prompt: 'Pick a name', options: ['Starter guide', 'First steps'], recommended: 1 }]
    }
  })
  expect(fittingConsoleRecords([record])).toMatchObject({
    records: [{ id: 'item:u1' }],
    leftOut: 0
  })
})

it('drops the question once the item no longer waits on the owner', () => {
  const record = consoleItemRecord(
    item({ status: 'working' }),
    () => undefined,
    (known) => known
  )
  expect(record.question).toBeUndefined()
})

it('keeps a title made from a prompt on this computer', () => {
  const db = new OrchestrationDb(':memory:')
  const run = db.runs.createRun({
    objective: 'x',
    coordinatorHandle: 'term_1',
    coordinatorPaneKey: null
  })
  const dispatchOf = (taskTitle?: string): string => {
    const task = db.tasks.createTask({ runId: run.id, spec: 'SECRET first line\nmore', taskTitle })
    db.db
      .prepare('INSERT INTO dispatch_contexts (id, run_id, task_id) VALUES (?, ?, ?)')
      .run(`d-${task.id}`, run.id, task.id)
    return `d-${task.id}`
  }
  expect(readConsoleDispatch(db, dispatchOf())).toEqual({ title: null, worktreeId: null })
  expect(readConsoleDispatch(db, dispatchOf('Count tokens'))?.title).toBe('Count tokens')
  db.close()
})
