import type { ConsoleData, WorkEntry } from './console-data.js'
import { leadOf, sinceChange } from './work-story.js'
import { formatSpan, spelled } from './console-text.js'
import { tasksOf } from './work-data.js'

export const STAGES = ['Plan', 'Build', 'Review', 'QA', 'Audit', 'Release'] as const

// Kairo knows no stages itself. A linked issue stands in a column of its Miotsu project, and the
// column's name says which stage that is; one that names none of these is where the building happens.
const NAMED: readonly (readonly [RegExp, number])[] = [
  [/review/i, 2],
  [/\bqa\b|test/i, 3],
  [/audit|approv/i, 4],
  [/releas|ship|deploy/i, 5],
  [/plan|backlog|to ?do|ready|split|agree/i, 0]
]

export function stageOf(entry: WorkEntry): number | undefined {
  const state = entry.issue?.state
  if (state === undefined) {
    return undefined
  }
  // A finished issue left its stage behind, so only its title still says which one that was.
  const words = state.type === 'completed' ? entry.title : state.name
  const named = NAMED.find(([name]) => name.test(words))?.[1]
  if (named !== undefined) {
    return named
  }
  return state.type === 'backlog' || state.type === 'unstarted'
    ? 0
    : state.type === 'canceled'
      ? undefined
      : 1
}

/** Where the work stands: its most pressing step's stage, or its own. */
export function currentStage(data: ConsoleData, entry: WorkEntry): number | undefined {
  return stageOf(leadOf(data, entry)) ?? stageOf(entry)
}

/** The furthest stage any part of it is planned for, which is where its line ends. */
export function lastStage(data: ConsoleData, entry: WorkEntry): number | undefined {
  const stages = [entry, ...tasksOf(data, entry)].flatMap((part) => stageOf(part) ?? [])
  return stages.length === 0 ? undefined : Math.max(...stages)
}

type StageCount = Readonly<{
  name: string
  index: number
  here: number
  running: number
  waiting: number
  longest: number
  longestWait: number
}>

export function countStages(data: ConsoleData, entries: readonly WorkEntry[]): StageCount[] {
  return STAGES.map((name, index) => {
    const here = entries
      .filter((entry) => currentStage(data, entry) === index)
      .map((entry) => leadOf(data, entry))
    return {
      name,
      index,
      here: here.length,
      running: here.filter(({ state }) => state === 'working').length,
      waiting: here.filter(({ state }) => state === 'waiting').length,
      longest: Math.max(0, ...here.map(sinceChange)),
      longestWait: Math.max(0, ...here.filter(({ state }) => state === 'waiting').map(sinceChange))
    }
  })
}

/** The stage where most work waits. */
export function slowestStage(
  data: ConsoleData,
  entries: readonly WorkEntry[]
): StageCount | undefined {
  const [slowest] = countStages(data, entries).toSorted(
    (a, b) => b.waiting - a.waiting || b.longest - a.longest
  )
  return slowest !== undefined && slowest.waiting > 0 ? slowest : undefined
}

/** Where work piles up, for the line under a title. */
export function flowLine(data: ConsoleData, entries: readonly WorkEntry[]): string {
  const slowest = slowestStage(data, entries)
  if (slowest !== undefined) {
    const { name, running, waiting, longest } = slowest
    return running === 0
      ? `${spelled(waiting)} waiting for ${name}, longest ${formatSpan(longest)}.`
      : `${name} is the slowest step: ${running} running, ${waiting} waiting, longest ${formatSpan(longest)}.`
  }
  const waiting = entries
    .map((entry) => leadOf(data, entry))
    .filter(({ state }) => state === 'waiting')
  return waiting.length === 0
    ? 'Nothing is waiting in line.'
    : `${spelled(waiting.length)} waiting, longest ${formatSpan(Math.max(...waiting.map(sinceChange)))}.`
}
