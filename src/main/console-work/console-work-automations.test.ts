import { expect, it } from 'vitest'
import type { Automation } from '../../shared/automations/automation-definition'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import { EVENT_ONLY_SCHEDULE } from '../../shared/automation-event-triggers'
import { WorkRecordSchema } from '../../../cloud/packages/connector-contract/src/work-messages'
import { consoleAutomationRecords } from './console-work-automations'

const NOW = 1_800_000_000_000
const nightly = {
  id: 'a1',
  name: 'Nightly',
  prompt: 'Say nothing of this',
  rrule: 'FREQ=DAILY;BYHOUR=2;BYMINUTE=0',
  dtstart: 1,
  enabled: true,
  nextRunAt: NOW + 60_000,
  updatedAt: 5,
  reuseSession: false,
  bot: { botId: 'ada', runsIn: 'new', resultsTo: 'chat' }
} as const
const run = {
  id: 'r1',
  automationId: 'a1',
  status: 'dispatched',
  trigger: 'manual',
  chatSessionId: 'chat-1',
  createdAt: 3,
  startedAt: null,
  dispatchedAt: 4,
  outputSnapshot: { content: 'Nor of this' }
} as const

const records = (automations: object[], runs: object[] = []) =>
  consoleAutomationRecords(
    {
      getRepos: () => [],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a record reads only the fields `nightly` gives.
      listAutomations: () => automations as Automation[],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a record reads only the fields `run` gives.
      listAutomationRuns: () => runs as AutomationRun[]
    },
    NOW
  )

it('says when an automation runs and how the last run went, never what it says', () => {
  const [record] = records([nightly], [run])
  expect(WorkRecordSchema.parse(record)).toEqual({
    kind: 'automation',
    id: 'automation:a1',
    cause: { kind: 'bot', id: 'ada' },
    botId: 'ada',
    title: 'Nightly',
    state: 'on',
    schedule: 'Daily at 2:00 AM',
    nextRunAt: NOW + 60_000,
    lastRun: { id: 'r1', state: 'running', startedAt: 4, byHand: true, canStop: true },
    changedAt: 5
  })
  expect(JSON.stringify(record)).not.toContain('of this')
})

it('offers no stop where the run shares its chat, and names a stopped run as that', () => {
  const inChat = { ...nightly, bot: { ...nightly.bot, runsIn: 'chat' } }
  expect(records([inChat], [run])[0]?.lastRun?.canStop).toBeUndefined()
  const stopped = { ...run, status: 'dispatch_failed', errorCode: 'runCancelled' }
  expect(records([nightly], [stopped])[0]?.lastRun?.state).toBe('stopped')
})

it('gives no next run to one that is paused or only waits for events', () => {
  expect(records([{ ...nightly, enabled: false }])[0]).toMatchObject({ state: 'paused' })
  expect(records([{ ...nightly, enabled: false }])[0]?.nextRunAt).toBeUndefined()
  const onEvents = {
    ...nightly,
    ...EVENT_ONLY_SCHEDULE,
    on: [{ source: 'github' }, { source: 'github' }]
  }
  const [record] = records([onEvents])
  expect(record).toMatchObject({ events: ['GitHub'] })
  expect(record?.schedule).toBeUndefined()
  expect(record?.nextRunAt).toBeUndefined()
})

it('leaves out a bot’s one-time wait', () => {
  expect(records([{ ...nightly, once: { by: NOW } }])).toEqual([])
})
