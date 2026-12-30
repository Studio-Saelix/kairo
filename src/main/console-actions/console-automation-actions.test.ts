import { beforeEach, expect, it, vi } from 'vitest'
import type { Automation } from '../../shared/automations/automation-definition'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import { EVENT_ONLY_SCHEDULE } from '../../shared/automation-event-triggers'
import { ConsoleAutomationSchema } from '../../../cloud/packages/connector-contract/src/console-action-messages'
import type { ConsoleOutcome } from '../lib/console-action-outcome'
import { runAutomationAction, type AutomationAction } from './console-automation-actions'

const review = {
  id: 'a1',
  name: 'Review',
  prompt: 'Look at yesterday’s pull requests.',
  rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
  dtstart: 1,
  timezone: 'America/Toronto',
  reuseSession: false,
  bot: { botId: 'ada', runsIn: 'new', resultsTo: 'chat' }
} as const
const working = { id: 'r1', status: 'dispatched', chatSessionId: 'chat-1' } as const

let automations: Partial<Automation>[]
let runs: Partial<AutomationRun>[]
const rpc = vi.fn<(method: string, params: unknown) => Promise<ConsoleOutcome>>()
const stopChat = vi.fn<(sessionId: string) => Promise<boolean>>()

beforeEach(() => {
  automations = [{ ...review }]
  runs = [{ ...working }]
  rpc.mockReset().mockResolvedValue({ ok: true })
  stopChat.mockReset().mockResolvedValue(true)
})

const act = (action: AutomationAction): Promise<ConsoleOutcome> =>
  runAutomationAction(
    {
      rpc,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the actions read only the fields `review` gives.
      automations: () => automations as Automation[],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the actions read only the fields `working` gives.
      runs: () => runs as AutomationRun[],
      bot: (botId) => (botId === 'ada' ? { agent: 'claude' } : undefined),
      stopChat
    },
    action,
    'd1'
  )
const open = async () => {
  const opened = await act({ do: 'automation.open', automationId: 'a1' })
  return ConsoleAutomationSchema.parse(opened.answer?.automation)
}

it('opens an automation with its schedule as the form shows it', async () => {
  expect(await open()).toMatchObject({
    name: 'Review',
    instructions: review.prompt,
    schedule: { kind: 'daily', hour: 9, minute: 0 },
    timezone: 'America/Toronto'
  })
  automations = [{ ...review, ...EVENT_ONLY_SCHEDULE }]
  expect((await open()).schedule).toBeNull()
  automations = [{ ...review, rrule: '*/7 * * * *' }]
  expect((await open()).schedule).toEqual({ kind: 'custom', text: '*/7 * * * *' })
})

it('saves an edit, and leaves the schedule and time zone nobody touched', async () => {
  const { version, name, timezone } = await open()
  const edit = { do: 'automation.update', automationId: 'a1', version, name, timezone } as const
  expect(await act({ ...edit, instructions: 'New' })).toEqual({ ok: true })
  expect(rpc).toHaveBeenLastCalledWith('automation.update', {
    id: 'a1',
    updates: { name: 'Review', prompt: 'New' }
  })
  await act({
    ...edit,
    instructions: 'New',
    timezone: 'UTC',
    schedule: { kind: 'weekly', day: 1, hour: 8, minute: 30 }
  })
  expect(rpc).toHaveBeenLastCalledWith('automation.update', {
    id: 'a1',
    updates: {
      name: 'Review',
      prompt: 'New',
      timezone: 'UTC',
      timezoneExplicit: true,
      rrule: 'FREQ=WEEKLY;BYDAY=MO;BYHOUR=8;BYMINUTE=30',
      dtstart: expect.any(Number)
    }
  })
})

it('never writes over an edit made in Kairo since it was opened', async () => {
  const { version } = await open()
  automations = [{ ...review, prompt: 'Changed in Kairo' }]
  const saved = await act({
    do: 'automation.update',
    automationId: 'a1',
    version,
    name: 'Review',
    instructions: 'Mine',
    timezone: 'UTC'
  })
  expect(saved).toMatchObject({
    ok: false,
    reason: 'changed',
    answer: { automation: { instructions: 'Changed in Kairo' } }
  })
  expect(rpc).not.toHaveBeenCalled()
})

it('makes one for a bot, and says which schedule it can’t read', async () => {
  const made = {
    do: 'automation.create',
    botId: 'ada',
    name: 'New',
    instructions: 'Do it',
    timezone: 'UTC'
  } as const
  await act({ ...made, schedule: { kind: 'hourly', minute: 5 } })
  expect(rpc).toHaveBeenCalledWith(
    'automation.create',
    expect.objectContaining({
      creationKey: 'console:d1',
      bot: { botId: 'ada', runsIn: 'new', resultsTo: 'chat' },
      rrule: 'FREQ=HOURLY;BYMINUTE=5'
    })
  )
  rpc.mockClear()
  const unread = await act({ ...made, schedule: { kind: 'custom', text: 'every now and then' } })
  expect(unread).toMatchObject({ ok: false, reason: 'invalid' })
  expect(await act({ ...made, botId: 'gone', schedule: { kind: 'hourly', minute: 5 } })).toEqual({
    ok: false,
    reason: 'not_found'
  })
  expect(rpc).not.toHaveBeenCalled()
})

it('stops the agent before it calls a run ended', async () => {
  const stop = { do: 'automation.stop', automationId: 'a1', runId: 'r1' } as const
  expect(await act(stop)).toEqual({ ok: true })
  expect(stopChat).toHaveBeenCalledWith('chat-1')
  expect(rpc).toHaveBeenCalledWith('automation.cancelRun', { automationId: 'a1', runId: 'r1' })

  rpc.mockClear()
  stopChat.mockResolvedValueOnce(false)
  expect(await act(stop)).toEqual({ ok: false, reason: 'failed' })
  runs = [{ ...working, status: 'completed' }]
  expect(await act(stop)).toEqual({ ok: false, reason: 'not_running' })
  expect(rpc).not.toHaveBeenCalled()
})

it('never stops a chat that holds more than the run', async () => {
  stopChat.mockClear()
  automations = [{ ...review, bot: { ...review.bot, runsIn: 'chat' } }]
  const stop = { do: 'automation.stop', automationId: 'a1', runId: 'r1' } as const
  expect(await act(stop)).toMatchObject({ ok: false, reason: 'invalid' })
  expect(stopChat).not.toHaveBeenCalled()
})

it('has nothing left to do when what it deletes is gone', async () => {
  automations = []
  expect(await act({ do: 'automation.delete', automationId: 'a1' })).toEqual({ ok: true })
  expect(await act({ do: 'automation.run', automationId: 'a1' })).toEqual({
    ok: false,
    reason: 'not_found'
  })
  expect(rpc).not.toHaveBeenCalled()
})
