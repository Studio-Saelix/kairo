import { machineLabel, type AutomationEntry, type ConsoleData } from './console-data.js'
import type { IconName, Tone } from './console-icons.js'
import type { AutomationKind } from './console-view.js'
import { formatClock, formatComing, readableKind } from './console-text.js'
import { botName } from './work-data.js'

export type Run = NonNullable<AutomationEntry['lastRun']>

export const RUNS: Readonly<Record<Run['state'], { tone: Tone; word: string }>> = {
  running: { tone: 'working', word: 'Running' },
  done: { tone: 'done', word: 'Done' },
  failed: { tone: 'bad', word: 'Failed' },
  stopped: { tone: 'quiet', word: 'Stopped' },
  skipped: { tone: 'quiet', word: 'Skipped' }
}

export const KIND_ICONS = {
  schedule: 'automations',
  wait: 'wait',
  event: 'event',
  webhook: 'hook'
} as const satisfies Record<Exclude<AutomationKind, 'all'>, IconName>

export const automationIdOf = (entry: AutomationEntry): string =>
  entry.id.replace(/^automation:/, '')

/** What starts it. One with a schedule beside its events counts as scheduled. */
export function automationKind(entry: AutomationEntry): Exclude<AutomationKind, 'all'> {
  if (entry.schedule !== undefined || entry.events === undefined) {
    return 'schedule'
  }
  return entry.events.some((event) => /webhook/i.test(event)) ? 'webhook' : 'event'
}

export function automationsOf(data: ConsoleData, project = ''): AutomationEntry[] {
  return (data.work.body?.records ?? [])
    .filter((row): row is AutomationEntry => row.kind === 'automation')
    .filter((entry) => project === '' || entry.project === project)
    .toSorted(
      (a, b) =>
        (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity) || a.title.localeCompare(b.title)
    )
}

export const findAutomation = (
  data: ConsoleData,
  machineId: string,
  id: string
): AutomationEntry | undefined =>
  automationsOf(data).find((entry) => entry.machineId === machineId && entry.id === id)

export function automationOwner(data: ConsoleData, entry: AutomationEntry): string {
  return entry.botId === undefined
    ? machineLabel(data, entry.machineId)
    : (botName(data, entry.machineId, entry.botId) ?? 'A bot')
}

export function startsOn(data: ConsoleData, entry: AutomationEntry): string {
  return (
    [
      entry.schedule === undefined ? undefined : plainSchedule(entry.schedule),
      ...eventsOf(data, entry)
    ]
      .filter(Boolean)
      .join('. ') || 'By hand'
  )
}

/** Kairo writes `Daily at 6:30 AM`; every other time on these pages reads `06:30`. */
function plainSchedule(words: string): string {
  return words
    .replace(/^Daily\b/, 'Every day')
    .replace(/\b(\d{1,2}):(\d\d)\s?(AM|PM)\b/g, (_, hour: string, minute: string, half: string) => {
      const hours = (Number(hour) % 12) + (half === 'PM' ? 12 : 0)
      return `${String(hours).padStart(2, '0')}:${minute}`
    })
}

/** What sets it off, from the rules its computer copied here, or only where it comes from. */
function eventsOf(data: ConsoleData, entry: AutomationEntry): string[] {
  const rules = (data.bots.body?.triggers ?? []).filter(
    ({ machineId, automationId }) =>
      machineId === entry.machineId && automationId === automationIdOf(entry)
  )
  if (entry.events === undefined || rules.length === 0) {
    return entry.events === undefined ? [] : [`On ${entry.events.join(', ')}`]
  }
  return rules.map(({ event, rule }) => {
    const places = Array.isArray(rule.in)
      ? rule.in.filter((place) => typeof place === 'string')
      : []
    const where = places.map((place) => place.split('/').at(-1)).join(' or ')
    return where === '' ? readableKind(event) : `${readableKind(event)} in ${where}`
  })
}

export function nextRun(at: number): { day: string; clock: string } {
  return { day: formatComing(at), clock: formatClock(at) }
}
