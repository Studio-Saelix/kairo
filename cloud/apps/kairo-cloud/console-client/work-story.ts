import type { ConsoleData, WorkEntry } from './console-data.js'
import {
  findWork,
  hostWord,
  isClosed,
  isInLine,
  isWork,
  tasksOf,
  topLevelWork,
  workState
} from './work-data.js'
import type { Tone } from './console-icons.js'

const PRESSING: readonly WorkEntry['state'][] = [
  'needs_you',
  'failed',
  'waiting',
  'working',
  'planned'
]

/** The part of it that says where it stands: an objective's most pressing step, or the item itself. */
export function leadOf(data: ConsoleData, entry: WorkEntry): WorkEntry {
  if (entry.kind !== 'objective' || isClosed(entry)) {
    return entry
  }
  const moving = tasksOf(data, entry).filter(
    (task) => PRESSING.includes(task.state) && !isInLine(data, task)
  )
  const [lead] = moving.toSorted((a, b) => PRESSING.indexOf(a.state) - PRESSING.indexOf(b.state))
  return lead ?? entry
}

/** The project it is in: by name where its computer says one, or by its issue's key. */
export function projectOf(data: ConsoleData, entry: WorkEntry): string | undefined {
  const issues = [entry, ...tasksOf(data, entry)].flatMap(({ issue }) =>
    issue === undefined ? [] : [issue]
  )
  const [first] = issues
  // KAI-42 is in KAI, and studio/app#42 in studio/app.
  return (
    issues.find(({ project }) => project !== undefined)?.project ??
    (first?.key.split(/#|-\d+$/)[0] || undefined)
  )
}

/** What has a page of its own: the objective of a step, or the work itself. */
export function topOf(data: ConsoleData, entry: WorkEntry): WorkEntry {
  return (
    (entry.parentId === undefined ? undefined : findWork(data, entry.machineId, entry.parentId)) ??
    entry
  )
}

export function projectsOf(data: ConsoleData): string[] {
  const names = topLevelWork(data).flatMap((entry) => projectOf(data, entry) ?? [])
  return [...new Set(names)].toSorted((a, b) => a.localeCompare(b))
}

export const isIn = (data: ConsoleData, project: string, entry: WorkEntry): boolean =>
  project === '' || projectOf(data, entry) === project

/** Open work, most pressing first, that failed lately included: someone has to look at it. */
export function openWork(data: ConsoleData, project: string): WorkEntry[] {
  return topLevelWork(data)
    .filter((entry) => (!isClosed(entry) || entry.state === 'failed') && isIn(data, project, entry))
    .toSorted(
      (a, b) => PRESSING.indexOf(a.state) - PRESSING.indexOf(b.state) || a.changedAt - b.changedAt
    )
}

export const questionsOf = (data: ConsoleData, project = ''): WorkEntry[] =>
  topLevelWork(data).filter((entry) => entry.state === 'needs_you' && isIn(data, project, entry))

/** Top-level work with a step that waits for this one. */
export function waitersOf(data: ConsoleData, entry: WorkEntry): WorkEntry[] {
  const parts = new Set([entry.id, ...tasksOf(data, entry).map((task) => task.id)])
  const waiting = (data.work.body?.records ?? [])
    .filter(isWork)
    .filter(
      (other) => other.machineId === entry.machineId && other.waitsOn?.some((id) => parts.has(id))
    )
    .map((other) => topOf(data, other))
  return [...new Set(waiting)].filter((other) => other.id !== entry.id)
}

export const sinceChange = (entry: WorkEntry): number => Date.now() - entry.changedAt

const isAway = (data: ConsoleData, entry: WorkEntry): boolean =>
  !hostWord(data, entry.machineId).isFresh

/** Held up: it failed, waits for something, its computer is away, or others wait for it. */
export function isWorthALook(data: ConsoleData, entry: WorkEntry): boolean {
  const { state } = leadOf(data, entry)
  return (
    state !== 'needs_you' &&
    (state === 'failed' ||
      state === 'waiting' ||
      isAway(data, entry) ||
      waitersOf(data, entry).length > 0)
  )
}

export const leadState = (data: ConsoleData, entry: WorkEntry): { tone: Tone; word: string } =>
  workState(data, leadOf(data, entry))

export type Column = 'needs_you' | 'stuck' | 'waiting' | 'working'

export function columnOf(data: ConsoleData, entry: WorkEntry): Column {
  const { state } = leadOf(data, entry)
  if (state === 'needs_you' || state === 'working') {
    return state
  }
  return state === 'failed' ? 'stuck' : 'waiting'
}
