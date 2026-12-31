import {
  hostLabel,
  machineLabel,
  type Bot,
  type ConsoleData,
  type WorkEntry,
  type WorkRow
} from './console-data.js'
import type { Tone } from './console-icons.js'

const STATES: Readonly<
  Record<WorkEntry['state'], { tone: Tone; now: string; lastKnown?: string }>
> = {
  needs_you: { tone: 'warn', now: 'Needs you', lastKnown: 'Had a question' },
  working: { tone: 'working', now: 'Working', lastKnown: 'Was working' },
  waiting: { tone: 'wait', now: 'Waiting', lastKnown: 'Was waiting' },
  planned: { tone: 'todo', now: 'Not started' },
  // How something ended stays true while its host is away.
  done: { tone: 'done', now: 'Done' },
  failed: { tone: 'bad', now: 'Failed' },
  canceled: { tone: 'quiet', now: 'Canceled' }
}
const BOT_STATES = {
  needs_you: { tone: 'warn', now: 'Needs you', lastKnown: 'Had a question' },
  working: { tone: 'working', now: 'Working', lastKnown: 'Was working' },
  available: { tone: 'quiet', now: 'Idle', lastKnown: 'Was idle' },
  paused: { tone: 'quiet', now: 'Paused', lastKnown: 'Was paused' }
} as const satisfies Record<string, { tone: Tone; now: string; lastKnown: string }>

const URGENCY: readonly WorkEntry['state'][] = ['needs_you', 'working', 'waiting', 'planned']

export const itemIdOf = (entry: WorkEntry): string => entry.id.replace(/^item:/, '')

export function isClosed(entry: WorkEntry): boolean {
  return !URGENCY.includes(entry.state)
}

export function isWork(row: WorkRow): row is WorkEntry {
  return row.kind !== 'bot' && row.kind !== 'automation'
}

/** What has a card of its own, most urgent first: a bot's items and whole objectives. */
export function topLevelWork(data: ConsoleData): WorkEntry[] {
  const rank = (entry: WorkEntry): number =>
    isClosed(entry) ? URGENCY.length : URGENCY.indexOf(entry.state)
  return (data.work.body?.records ?? [])
    .filter(isWork)
    .filter((entry) => entry.kind !== 'task')
    .toSorted((a, b) => rank(a) - rank(b) || b.changedAt - a.changedAt)
}

export function findWork(data: ConsoleData, machineId: string, id: string): WorkEntry | undefined {
  return data.work.body?.records
    .filter(isWork)
    .find((entry) => entry.machineId === machineId && entry.id === id)
}

export function tasksOf(data: ConsoleData, objective: WorkEntry): WorkEntry[] {
  return (data.work.body?.records ?? [])
    .filter(isWork)
    .filter((entry) => entry.machineId === objective.machineId && entry.parentId === objective.id)
    .toSorted((a, b) => a.createdAt - b.createdAt)
}

/** The first thing it waits for that is itself still open. */
export function blockerOf(data: ConsoleData, entry: WorkEntry): WorkEntry | undefined {
  return entry.waitsOn
    ?.map((id) => findWork(data, entry.machineId, id))
    .find((other) => other !== undefined && other.state !== 'done')
}

/** When its host last confirmed it, and whether that is recent enough to call it the state now. */
export function hostWord(
  data: ConsoleData,
  machineId: string
): { isFresh: boolean; reportedAt: string | null } {
  const host = data.work.body?.hosts.find((entry) => entry.machineId === machineId)
  return { isFresh: host?.isFresh ?? false, reportedAt: host?.reportedAt ?? null }
}

/** A step that only waits for steps before it in the same objective: its turn hasn't come yet. */
export function isInLine(data: ConsoleData, entry: WorkEntry): boolean {
  return (
    entry.kind === 'task' &&
    entry.state === 'waiting' &&
    (entry.waitsOn?.every(
      (id) => findWork(data, entry.machineId, id)?.parentId === entry.parentId
    ) ??
      false)
  )
}

export function workState(data: ConsoleData, entry: WorkEntry): { tone: Tone; word: string } {
  const { tone, now, lastKnown } = STATES[isInLine(data, entry) ? 'planned' : entry.state]
  return lastKnown === undefined || hostWord(data, entry.machineId).isFresh
    ? { tone, word: now }
    : { tone: 'away', word: lastKnown }
}

export function botWork(
  data: ConsoleData,
  machineId: string,
  botId: string
): { tone: Tone; word: string } | null {
  const row = data.work.body?.records.find(
    (entry) => entry.machineId === machineId && entry.id === `bot:${botId}`
  )
  if (row?.kind !== 'bot') {
    return null
  }
  const { tone, now, lastKnown } = BOT_STATES[row.state]
  return hostWord(data, machineId).isFresh ? { tone, word: now } : { tone: 'away', word: lastKnown }
}

/** What its computer last said, which is newer than the copy the bots' list keeps. */
export function isBotPaused(
  data: ConsoleData,
  bot: Pick<Bot, 'machineId' | 'botId' | 'paused'>
): boolean {
  const row = data.work.body?.records.find(
    (entry) => entry.machineId === bot.machineId && entry.id === `bot:${bot.botId}`
  )
  return row?.kind === 'bot' && row.state !== 'working' && row.state !== 'needs_you'
    ? row.state === 'paused'
    : bot.paused
}

export function botName(data: ConsoleData, machineId: string, botId: string): string | undefined {
  const row = data.work.body?.records.find(
    (entry) => entry.machineId === machineId && entry.id === `bot:${botId}`
  )
  return row?.kind === 'bot'
    ? row.name
    : data.bots.body?.bots.find((bot) => bot.machineId === machineId && bot.botId === botId)?.name
}

/** The project tool it lives in. A Kairo too old to name one knows only Miotsu. */
export const toolOf = ({ tool }: { tool?: WorkEntry['tool'] }): string => tool?.name ?? 'Miotsu'

/** Whether a computer's sign-in to an issue's tool lets it do this there. */
export const toolAllows = (
  data: ConsoleData,
  machineId: string,
  { tool }: { tool?: WorkEntry['tool'] },
  what: string
): boolean =>
  data.work.body?.hosts
    .find((host) => host.machineId === machineId)
    ?.tools?.find(({ id }) => id === (tool?.id ?? 'miotsu'))
    ?.allows.includes(what) === true

export type IssueTool = Readonly<{ machineId: string; id: string; name: string }>

/** Every project tool a new issue can go to, by the computer whose sign-in takes it there. */
export const issueToolsOf = (data: ConsoleData): IssueTool[] =>
  (data.work.body?.hosts ?? []).flatMap(({ machineId, tools }) =>
    (tools ?? []).flatMap(({ id, name, allows }) =>
      allows.includes('create') ? [{ machineId, id, name }] : []
    )
  )

// GitHub and GitLab hold more than issues, and things are on them, not in them.
const isCodeHost = (tool: string): boolean => /^Git(Hub|Lab)$/.test(tool)
export const openIn = (tool: string): string => `Open ${isCodeHost(tool) ? 'on' : 'in'} ${tool}`
export const issuesIn = (tool: string): string =>
  isCodeHost(tool) ? `Issues on ${tool}` : `In ${tool}`

/** studio/app#42 without its repository, where there is little room, as beside a title. */
export const shortKey = (key: string): string =>
  key.includes('#') ? `#${key.split('#').at(-1)}` : key

export function ownerLabel(data: ConsoleData, entry: WorkEntry): string {
  if (entry.botId === undefined) {
    return entry.kind === 'task' ? 'Step of an objective' : `${toolOf(entry)} objective`
  }
  return botName(data, entry.machineId, entry.botId) ?? 'A bot'
}

export function stamp(time: number): string {
  return new Date(time).toISOString()
}

export function leftOutNotes(data: ConsoleData): string[] {
  return (data.work.body?.hosts ?? [])
    .filter((host) => host.leftOut > 0)
    .map((host) => `${host.leftOut} more on ${machineLabel(data, host.machineId)}`)
}

/** Null once some host reports its work; until then, why there is none to show. */
export function whyNoWork(data: ConsoleData): string | null {
  if ((data.work.body?.hosts.length ?? 0) > 0) {
    return null
  }
  const hosts = data.hosts.body?.hosts.filter((host) => host.revokedAt === null) ?? []
  if (hosts.length === 0) {
    return 'Sign in from Kairo on a computer, and what its bots do appears here.'
  }
  const [only] = hosts
  return hosts.length === 1 && only !== undefined
    ? `${hostLabel(only)} doesn’t report its work yet. It needs a newer Kairo.`
    : 'None of your hosts reports its work yet. They need a newer Kairo.'
}

export type BotView = Readonly<{
  machineId: string
  id: string
  name: string
  tone: Tone
  word: string
  /** What the cloud keeps of it besides its work. Missing until its computer has connected once. */
  bot: Bot | undefined
}>

const BOT_ORDER: readonly Tone[] = ['warn', 'away', 'working']

/** Every bot, the ones that need something first. */
export function botsOf(data: ConsoleData): BotView[] {
  const listed = data.bots.body?.bots ?? []
  const reported = (data.work.body?.records ?? [])
    .filter((row) => row.kind === 'bot')
    .map((row) => ({ machineId: row.machineId, id: row.id.replace(/^bot:/, ''), name: row.name }))
  const others = listed
    .filter(
      (bot) => !reported.some((row) => row.machineId === bot.machineId && row.id === bot.botId)
    )
    .map((bot) => ({ machineId: bot.machineId, id: bot.botId, name: bot.name }))
  const rank = (tone: Tone): number =>
    BOT_ORDER.includes(tone) ? BOT_ORDER.indexOf(tone) : BOT_ORDER.length
  return [...reported, ...others]
    .map((row) => {
      const bot = listed.find(
        (entry) => entry.machineId === row.machineId && entry.botId === row.id
      )
      return { ...row, ...(botWork(data, row.machineId, row.id) ?? quietState(bot)), bot }
    })
    .toSorted((a, b) => rank(a.tone) - rank(b.tone) || a.name.localeCompare(b.name))
}

const quietState = (bot: Bot | undefined): { tone: Tone; word: string } => ({
  tone: 'quiet',
  word: bot?.paused ? 'Paused' : 'Idle'
})

/** What is on a bot's list and still open, the one it is on first. */
export function openWorkOf(data: ConsoleData, machineId: string, botId: string): WorkEntry[] {
  return (data.work.body?.records ?? [])
    .filter(isWork)
    .filter((entry) => entry.machineId === machineId && entry.botId === botId && !isClosed(entry))
    .toSorted(
      (a, b) => URGENCY.indexOf(a.state) - URGENCY.indexOf(b.state) || b.changedAt - a.changedAt
    )
}
