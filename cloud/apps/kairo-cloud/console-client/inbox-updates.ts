import { countedHosts, hostLabel, hostState, type ConsoleData } from './console-data.js'
import type { Tone } from './console-icons.js'
import type { Target } from './console-routes.js'
import { count } from './console-text.js'
import { isClosed, ownerLabel, topLevelWork } from './work-data.js'
import { isIn } from './work-story.js'

export type Update = Readonly<{
  key: string
  tone: Tone
  title: string
  about: string
  at: number
  machineId: string
  /** The work it is about, or a computer when missing. */
  work?: Target
}>

const WORDS = {
  done: { tone: 'done', says: 'finished this' },
  failed: { tone: 'bad', says: 'could not finish this' },
  canceled: { tone: 'quiet', says: 'dropped this' }
} as const satisfies Record<string, { tone: Tone; says: string }>

/** What ended lately, and which computers went away, newest first. */
export function updatesOf(data: ConsoleData, project = ''): Update[] {
  const ended = topLevelWork(data)
    .filter((entry) => isClosed(entry) && isIn(data, project, entry))
    .map((entry) => {
      const { tone, says } = WORDS[entry.state as keyof typeof WORDS]
      const at = entry.closedAt ?? entry.changedAt
      return {
        key: `${entry.machineId}/${entry.id}/${at}`,
        tone,
        title: entry.title,
        about: `${ownerLabel(data, entry)} ${says}.`,
        at,
        machineId: entry.machineId,
        work: { machineId: entry.machineId, id: entry.id }
      }
    })
  const away = (project === '' ? (countedHosts(data) ?? []) : [])
    .filter((host) => hostState(host) === 'offline' && host.lastHeardAt !== null)
    .map((host) => {
      const waiting =
        data.deliveries.body?.machines.find((entry) => entry.machineId === host.machineId)
          ?.openCount ?? 0
      return {
        key: `${host.machineId}/${host.lastHeardAt}`,
        tone: 'away' as const,
        title: `${hostLabel(host)} went away`,
        about:
          waiting > 0
            ? `${count(waiting, 'event waits', 'events wait')} for it.`
            : 'Nothing waits for it.',
        at: Date.parse(host.lastHeardAt ?? ''),
        machineId: host.machineId
      }
    })
  return [...ended, ...away].toSorted((a, b) => b.at - a.at)
}
