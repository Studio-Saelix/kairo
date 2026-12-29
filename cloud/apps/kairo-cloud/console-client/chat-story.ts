import type {
  ConsoleChatItem,
  ConsoleChatStep,
  ConsoleChatWorker
} from '@orca-cloud/connector-contract'
import type { OpenChat, SetAside } from './console-chats.js'
import { count } from './console-text.js'
import type { OrbShape } from './orb-shapes.js'

type Said = Extract<ConsoleChatItem, { kind: 'said' }>
export type Step = Extract<ConsoleChatItem, { kind: 'step' }>
type Note = Extract<ConsoleChatItem, { kind: 'note' }>

/** What was done, what is being done, and the same done several times. */
const STEP_WORDS: Readonly<
  Record<ConsoleChatStep, readonly [did: string, doing: string, many: (n: number) => string]>
> = {
  read: ['read', 'reading', (n) => `read ${n} files`],
  edit: ['changed', 'changing', (n) => `changed ${n} files`],
  search: ['searched the files', 'searching the files', (n) => `searched the files ${n} times`],
  list: [
    'looked through a folder',
    'looking through a folder',
    (n) => `looked through ${n} folders`
  ],
  command: ['ran a command', 'running a command', (n) => `ran ${n} commands`],
  web: ['searched the web', 'searching the web', (n) => `searched the web ${n} times`],
  browser: ['used the browser', 'using the browser', () => 'used the browser'],
  app: ['used', 'using', (n) => `used apps ${n} times`],
  worker: ['started a worker', 'starting a worker', (n) => `split the work between ${n} workers`],
  plan: ['updated its plan', 'updating its plan', () => 'updated its plan'],
  tool: ['used', 'using', (n) => `used tools ${n} times`]
}
const NAMELESS: Partial<Record<ConsoleChatStep, readonly [string, string]>> = {
  read: ['read a file', 'reading a file'],
  edit: ['changed files', 'changing files'],
  app: ['used an app', 'using an app'],
  tool: ['used a tool', 'using a tool']
}

const capital = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1)
export const isRunning = (item: ConsoleChatItem): boolean =>
  (item.kind === 'step' && item.state === 'running') || (item.kind === 'said' && item.live === true)

/** Steps of one kind in a row, as one line. */
export type StepRun = Readonly<{
  id: string
  at: number
  step: ConsoleChatStep
  worker: string | undefined
  names: readonly string[]
  steps: readonly Step[]
  isRunning: boolean
  hasFailed: boolean
}>

function runOf(steps: readonly [Step, ...Step[]]): StepRun {
  const [first] = steps
  return {
    id: first.id,
    at: first.at,
    step: first.step,
    worker: first.worker,
    names: [...new Set(steps.flatMap(({ name }) => name ?? []))],
    steps,
    isRunning: steps.some(isRunning),
    hasFailed: steps.at(-1)?.state === 'failed'
  }
}

export function stepRuns(steps: readonly Step[]): StepRun[] {
  const runs: [Step, ...Step[]][] = []
  for (const step of steps) {
    const last = runs.at(-1)
    if (last && last[0].step === step.step && last[0].worker === step.worker) {
      last.push(step)
    } else {
      runs.push([step])
    }
  }
  return runs.map(runOf)
}

function wordsOf({ step, names, steps, isRunning: running }: StepRun): string {
  const [did, doing, many] = STEP_WORDS[step]
  const [didUnnamed, doingUnnamed] = NAMELESS[step] ?? [did, doing]
  const isNamed = names.length > 0
  if (running) {
    return isNamed ? doing : doingUnnamed
  }
  if (names.length === 1 || steps.length === 1) {
    return isNamed ? did : didUnnamed
  }
  return many(isNamed ? names.length : steps.length)
}

/** `Reading`, for a list of what goes on now. */
export const doingWords = (run: StepRun): string => capital(wordsOf({ ...run, isRunning: true }))
export const doingStep = (step: ConsoleChatStep, isNamed: boolean): string =>
  capital(isNamed ? STEP_WORDS[step][1] : (NAMELESS[step]?.[1] ?? STEP_WORDS[step][1]))
const STEP_SHAPES: Readonly<Record<ConsoleChatStep, OrbShape>> = {
  read: 'searching',
  search: 'searching',
  list: 'searching',
  web: 'searching',
  browser: 'searching',
  command: 'solving',
  app: 'solving',
  tool: 'solving',
  edit: 'composing',
  worker: 'composing',
  plan: 'composing'
}

/** The kind of work a bot is on right now. */
export function shapeOf(items: readonly ConsoleChatItem[]): OrbShape {
  const now = items.findLast(
    (item) =>
      item.worker === undefined &&
      ((item.kind === 'step' && item.state === 'running') ||
        (item.kind === 'said' && item.live === true))
  )
  return now?.kind === 'step' ? STEP_SHAPES[now.step] : now === undefined ? 'working' : 'composing'
}

export const didWords = (run: StepRun): string => capital(wordsOf(run))

/** What the bot itself does right now, and with how many helpers; null while it does nothing we can name. */
export function doingNow({ items, state }: Pick<OpenChat, 'items' | 'state'>): string | null {
  const step = items.findLast(
    (item): item is Step =>
      item.kind === 'step' && item.worker === undefined && item.state === 'running'
  )
  if (step === undefined || state?.turn == null) {
    return null
  }
  const helpers = state.workers.filter((worker) => worker.state === 'working').length
  const doing = `${doingStep(step.step, step.name !== undefined)}${step.name === undefined ? '' : ` ${step.name}`}`
  return helpers === 0 ? doing : `${doing}, with ${count(helpers, 'worker')}`
}

/** `1.2s`, `48s`, `3m 05s`. */
export function formatTook(ms: number): string {
  const seconds = ms / 1000
  if (seconds < 60) {
    return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`
  }
  return `${Math.floor(seconds / 60)}m ${String(Math.floor(seconds % 60)).padStart(2, '0')}s`
}

/** How long steps took, or null where the computer didn't say. */
export function tookOf(steps: readonly Step[], now: number): number | null {
  const spans = steps.map(({ at, endedAt, state }) =>
    state === 'running' ? now - at : endedAt === undefined ? null : endedAt - at
  )
  return spans.every((span) => span !== null)
    ? spans.reduce((sum, span) => sum + Math.max(0, span), 0)
    : null
}

export type ChatBlock =
  | Readonly<{ kind: 'said'; item: Said }>
  | Readonly<{ kind: 'note'; item: Note }>
  | Readonly<{ kind: 'steps'; id: string; steps: readonly Step[] }>

/** The chat between a person and the bot itself: its workers' steps are in Activity. */
export function chatBlocks(items: readonly ConsoleChatItem[]): ChatBlock[] {
  const blocks: ChatBlock[] = []
  for (const item of items) {
    if (item.worker !== undefined) {
      continue
    }
    const last = blocks.at(-1)
    if (item.kind !== 'step') {
      blocks.push(item.kind === 'said' ? { kind: 'said', item } : { kind: 'note', item })
    } else if (last?.kind === 'steps') {
      blocks[blocks.length - 1] = { ...last, steps: [...last.steps, item] }
    } else {
      blocks.push({ kind: 'steps', id: item.id, steps: [item] })
    }
  }
  return blocks
}

/** What the running turn did since it was asked, newest last. */
export function turnRuns(items: readonly ConsoleChatItem[]): StepRun[] {
  const asked = items.findLastIndex((item) => item.kind === 'said' && item.by !== 'bot')
  return stepRuns(
    items
      .slice(asked + 1)
      .filter((item): item is Step => item.kind === 'step' && item.worker === undefined)
  )
}

export type ActivityRow = Readonly<{
  id: string
  at: number
  /** A worker's name; the bot itself where absent. */
  who: string | undefined
  words: string
  chip: string | undefined
  more: string | undefined
  tone: 'step' | 'bad' | 'ask'
  /** 0 for the bot; a worker keeps its own until it is done. */
  lane: number
  joins: readonly number[]
  isRunning: boolean
  isAside: boolean
  heading: string | undefined
  /** Going back to here drops this message and everything after it. */
  backTo: string | undefined
}>

const NOTES: Readonly<Record<Note['note'], (open: boolean) => string>> = {
  asks: (open) => (open ? 'asks' : 'asked'),
  problem: () => 'ran into a problem',
  stopped: () => 'was stopped',
  cleared: () => 'started over',
  shortened: () => 'shortened what it keeps in mind'
}
const HEADING_LENGTH = 72

const firstLine = (text: string): string => {
  const line = text.split('\n', 1)[0] ?? ''
  return line.length > HEADING_LENGTH ? `${line.slice(0, HEADING_LENGTH).trimEnd()}…` : line
}

type Draft = Omit<ActivityRow, 'lane' | 'joins' | 'who'> & { worker: string | undefined }

function stepRow(run: StepRun, isAside: boolean): Draft {
  const sum = (of: (step: Step) => number | undefined): number =>
    run.steps.reduce((all, step) => all + (of(step) ?? 0), 0)
  const added = sum((step) => step.added)
  const removed = sum((step) => step.removed)
  const words = wordsOf(run)
  return {
    id: run.id,
    at: run.steps.at(-1)?.at ?? run.at,
    worker: run.worker,
    words: run.isRunning ? `is ${words}` : words,
    chip: run.names.length === 1 || run.isRunning ? run.names.at(-1) : undefined,
    more: run.hasFailed ? 'Failed' : added + removed > 0 ? `+${added} −${removed}` : undefined,
    tone: run.hasFailed ? 'bad' : 'step',
    isRunning: run.isRunning && !isAside,
    isAside,
    heading: undefined,
    backTo: undefined
  }
}

function saidRow(item: Said, isAside: boolean): Draft {
  const words =
    item.by === 'bot'
      ? item.live
        ? 'is writing its answer'
        : 'answered'
      : item.by === 'you'
        ? 'read your message'
        : 'read a message from'
  return {
    id: item.id,
    at: item.at,
    worker: item.worker,
    words,
    chip: item.by === 'other' ? (item.name ?? 'someone else') : undefined,
    more: undefined,
    tone: 'step',
    isRunning: item.live === true && !isAside,
    isAside,
    heading: item.by === 'bot' ? undefined : firstLine(item.text),
    backTo: undefined
  }
}

const noteRow = (item: Note, isAside: boolean): Draft => ({
  id: item.id,
  at: item.at,
  worker: item.worker,
  words:
    item.text === undefined
      ? NOTES[item.note](item.open === true)
      : `${NOTES[item.note](item.open === true)}: ${item.text}`,
  chip: undefined,
  more: undefined,
  tone: item.note === 'problem' ? 'bad' : item.note === 'asks' ? 'ask' : 'step',
  isRunning: false,
  isAside,
  heading: undefined,
  backTo: undefined
})

function draftsOf(items: readonly ConsoleChatItem[], isAside: boolean): Draft[] {
  const drafts: Draft[] = []
  let steps: Step[] = []
  const flush = (): void => {
    drafts.push(...stepRuns(steps).map((run) => stepRow(run, isAside)))
    steps = []
  }
  items.forEach((item, index) => {
    if (item.kind === 'step') {
      steps.push(item)
      return
    }
    // What it says between two steps is in the chat; here only the end of an answer counts.
    const next = items.slice(index + 1).find(({ worker }) => worker === item.worker)
    if (
      item.kind === 'said' &&
      item.by === 'bot' &&
      !item.live &&
      next !== undefined &&
      next.kind !== 'said'
    ) {
      return
    }
    flush()
    drafts.push(item.kind === 'said' ? saidRow(item, isAside) : noteRow(item, isAside))
  })
  flush()
  return drafts
}

/** Everything a bot did, in order, with each worker on a line of its own that comes back when it is done. */
export function activityRows(
  items: readonly ConsoleChatItem[],
  aside: readonly SetAside[],
  workers: readonly ConsoleChatWorker[]
): ActivityRow[] {
  const drafts = draftsOf(items, false)
  // The last thing before a message it can go back to is where going back lands.
  for (const item of items) {
    if (item.kind === 'said' && item.back) {
      const index = drafts.findIndex(({ id }) => id === item.id)
      const before = drafts[index - 1]
      if (before && before.worker === undefined) {
        drafts[index - 1] = { ...before, backTo: item.id }
      }
    }
  }
  for (const dropped of aside) {
    const after = items.findIndex(({ id }) => id === dropped.afterId)
    const kept = new Set(items.slice(0, after + 1).map(({ id }) => id))
    const index = drafts.findLastIndex(({ id, isAside }) => isAside || kept.has(id))
    drafts.splice(index + 1, 0, ...draftsOf(dropped.items, true))
  }

  const nameOf = (id: string): string =>
    workers.find((worker) => worker.id === id)?.name ?? 'Worker'
  const isDone = (id: string): boolean =>
    workers.find((worker) => worker.id === id)?.state !== 'working'
  const lanes = new Map<string, number>()
  return drafts.map((draft, index) => {
    const { worker, ...row } = draft
    if (worker === undefined) {
      // It takes a worker's result in once nothing more comes from that one.
      const joins = [...lanes].filter(
        ([id]) => isDone(id) && !drafts.slice(index).some((later) => later.worker === id)
      )
      joins.forEach(([id]) => lanes.delete(id))
      return { ...row, who: undefined, lane: 0, joins: joins.map(([, lane]) => lane) }
    }
    const taken = new Set(lanes.values())
    let lane = lanes.get(worker) ?? 1
    while (!lanes.has(worker) && taken.has(lane)) {
      lane += 1
    }
    lanes.set(worker, lane)
    return { ...row, who: nameOf(worker), lane, joins: [] }
  })
}
