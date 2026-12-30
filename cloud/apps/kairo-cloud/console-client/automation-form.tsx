import type { ConsoleAutomation, ConsoleSchedule } from '@orca-cloud/connector-contract'
import { useState, type FormEvent, type ReactNode } from 'react'
import { AwayNote, Problem, useAction } from './action-parts.js'
import { whyNoActions } from './console-actions.js'
import { hostState, machineLabel, useConsole, type Bot } from './console-data.js'
import { Empty } from './page-parts.js'

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const KINDS: readonly { kind: ConsoleSchedule['kind']; label: string }[] = [
  { kind: 'hourly', label: 'Every hour' },
  { kind: 'daily', label: 'Every day' },
  { kind: 'weekdays', label: 'Every weekday' },
  { kind: 'weekly', label: 'Every week' },
  { kind: 'custom', label: 'Custom' }
]
const MORNING: ConsoleSchedule = { kind: 'daily', hour: 9, minute: 0 }

const two = (value: number): string => String(value).padStart(2, '0')

function readSchedule(form: FormData): ConsoleSchedule | null {
  const kind = form.get('kind')
  const minute = Number(form.get('minute') ?? 0)
  const [hour = 0, past = 0] = String(form.get('time') ?? '')
    .split(':')
    .map(Number)
  switch (kind) {
    case 'hourly':
      return { kind, minute }
    case 'daily':
    case 'weekdays':
      return { kind, hour, minute: past }
    case 'weekly':
      return { kind, day: Number(form.get('day')), hour, minute: past }
    case 'custom':
      return { kind, text: String(form.get('text') ?? '').trim() }
    default:
      return null
  }
}

function ScheduleFields({
  schedule,
  canBeNone
}: {
  schedule: ConsoleSchedule | null
  canBeNone: boolean
}): ReactNode {
  const [kind, setKind] = useState<ConsoleSchedule['kind'] | 'none'>(schedule?.kind ?? 'none')
  const at = schedule !== null && 'hour' in schedule ? schedule : MORNING
  return (
    <div className="field-row">
      <label className="field">
        When
        <select
          name="kind"
          value={kind}
          onChange={(event) => setKind(event.target.value as typeof kind)}
        >
          {canBeNone && <option value="none">Only on its events</option>}
          {KINDS.map((entry) => (
            <option key={entry.kind} value={entry.kind}>
              {entry.label}
            </option>
          ))}
        </select>
      </label>
      {kind === 'weekly' && (
        <label className="field">
          Day
          <select name="day" defaultValue={schedule?.kind === 'weekly' ? schedule.day : 1}>
            {DAYS.map((day, index) => (
              <option key={day} value={index}>
                {day}
              </option>
            ))}
          </select>
        </label>
      )}
      {(kind === 'daily' || kind === 'weekdays' || kind === 'weekly') && (
        <label className="field">
          At
          <input
            name="time"
            type="time"
            required
            defaultValue={'hour' in at ? `${two(at.hour)}:${two(at.minute)}` : '09:00'}
          />
        </label>
      )}
      {kind === 'hourly' && (
        <label className="field">
          Minutes past
          <input
            name="minute"
            type="number"
            min={0}
            max={59}
            required
            defaultValue={schedule?.kind === 'hourly' ? schedule.minute : 0}
          />
        </label>
      )}
      {kind === 'custom' && (
        <label className="field">
          Cron expression
          <input
            name="text"
            type="text"
            required
            maxLength={500}
            placeholder="0 9 1 * *"
            spellCheck={false}
            defaultValue={schedule?.kind === 'custom' ? schedule.text : ''}
          />
        </label>
      )}
    </div>
  )
}

function Fields({
  opened,
  timezone
}: {
  opened: ConsoleAutomation | null
  timezone: string
}): ReactNode {
  const zones = Intl.supportedValuesOf('timeZone')
  return (
    <>
      <label className="field">
        Name
        <input name="name" type="text" defaultValue={opened?.name} maxLength={200} required />
      </label>
      <label className="field">
        What it does each time
        <textarea
          name="instructions"
          rows={8}
          maxLength={50_000}
          defaultValue={opened?.instructions}
          required
        />
      </label>
      <ScheduleFields
        schedule={opened === null ? MORNING : opened.schedule}
        canBeNone={opened !== null && opened.schedule === null}
      />
      <label className="field">
        Time zone
        <select name="timezone" defaultValue={timezone}>
          {[...new Set([timezone, ...zones])].map((zone) => (
            <option key={zone}>{zone}</option>
          ))}
        </select>
      </label>
    </>
  )
}

const fieldsOf = (form: FormData) => ({
  name: String(form.get('name') ?? '').trim(),
  instructions: String(form.get('instructions') ?? '')
    .replaceAll('\r\n', '\n')
    .trim(),
  timezone: String(form.get('timezone'))
})

export function EditAutomation({
  machineId,
  automationId,
  opened,
  onOpened,
  onClose
}: {
  machineId: string
  automationId: string
  opened: ConsoleAutomation
  onOpened: (automation: ConsoleAutomation) => void
  onClose: () => void
}): ReactNode {
  const { act, isBusy, problem } = useAction(machineId)
  const [newer, setNewer] = useState<ConsoleAutomation | null>(null)
  const save = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (isBusy) {
      return
    }
    const form = new FormData(event.currentTarget)
    const schedule = readSchedule(form)
    const isMoved =
      schedule !== null && JSON.stringify(schedule) !== JSON.stringify(opened.schedule)
    const result = await act(
      {
        do: 'automation.update',
        automationId,
        version: opened.version,
        ...fieldsOf(form),
        ...(isMoved ? { schedule } : {})
      },
      { done: 'Saved in Kairo.' }
    )
    if (result.ok) {
      onClose()
    } else if (result.answer.automation) {
      setNewer(result.answer.automation)
    }
  }
  return (
    <form className="ask" onSubmit={(event) => void save(event)} aria-busy={isBusy}>
      <Fields opened={opened} timezone={opened.timezone} />
      <AwayNote machineId={machineId} isHeld={false} />
      <Problem>{problem}</Problem>
      <div className="buttons">
        <button type="submit" className="button" disabled={isBusy}>
          {isBusy ? 'One moment' : 'Save'}
        </button>
        {newer !== null && (
          <button type="button" className="button" onClick={() => onOpened(newer)}>
            Show what Kairo has now
          </button>
        )}
        <button type="button" className="button plain" disabled={isBusy} onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  )
}

const keyOf = (bot: Bot): string => JSON.stringify([bot.machineId, bot.botId])

export function NewAutomation(): ReactNode {
  const { data, select } = useConsole()
  const bots = (data.bots.body?.bots ?? []).filter(
    (bot) => whyNoActions(data, bot.machineId) === null
  )
  const [picked, setPicked] = useState<string | null>(null)
  const bot = bots.find((entry) => keyOf(entry) === picked) ?? bots[0]
  const { act, isBusy, problem } = useAction(bot?.machineId ?? '')
  if (bot === undefined) {
    const [first] = data.bots.body?.bots ?? []
    return (
      <Empty>
        {first === undefined
          ? 'An automation needs a bot to run it. Make one in Kairo first.'
          : whyNoActions(data, first.machineId)}
      </Empty>
    )
  }
  const make = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const schedule = readSchedule(form)
    if (isBusy || schedule === null) {
      return
    }
    const result = await act(
      { do: 'automation.create', botId: bot.botId, ...fieldsOf(form), schedule },
      { done: `${bot.name} has a new automation.` }
    )
    if (result.ok) {
      select(null)
    }
  }
  const host = data.hosts.body?.hosts.find((entry) => entry.machineId === bot.machineId)
  return (
    <form className="ask" onSubmit={(event) => void make(event)} aria-busy={isBusy}>
      <label className="field">
        Bot
        <select value={keyOf(bot)} onChange={(event) => setPicked(event.target.value)}>
          {bots.map((entry) => (
            <option key={keyOf(entry)} value={keyOf(entry)}>
              {entry.name} on {machineLabel(data, entry.machineId)}
            </option>
          ))}
        </select>
      </label>
      <Fields opened={null} timezone={Intl.DateTimeFormat().resolvedOptions().timeZone} />
      <p className="fine-print">
        Each run is a new conversation with {bot.name}, and its result goes to the bot’s Chat. Make
        one that runs in a project, or on events, in Kairo.
      </p>
      {host !== undefined && hostState(host) !== 'online' && (
        <AwayNote machineId={bot.machineId} isHeld={false} />
      )}
      <Problem>{problem}</Problem>
      <button type="submit" className="button" disabled={isBusy}>
        {isBusy ? 'One moment' : 'Create'}
      </button>
    </form>
  )
}
