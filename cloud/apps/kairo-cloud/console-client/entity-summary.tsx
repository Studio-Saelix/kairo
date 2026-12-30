import type { ReactNode } from 'react'
import {
  hostLabel,
  hostState,
  machineLabel,
  type ConsoleData,
  type WorkEntry
} from './console-data.js'
import type { IconName, Tone } from './console-icons.js'
import type { Target } from './console-routes.js'
import { agentName, ago, formatClock, formatDay, spelled } from './console-text.js'
import type { PreviewEntity } from './entity-mention.js'
import { pullRequestFacts, standing } from './pull-requests.js'
import {
  blockerOf,
  botsOf,
  findWork,
  hostWord,
  isClosed,
  openIn,
  openWorkOf,
  shortKey,
  stamp,
  tasksOf,
  toolOf
} from './work-data.js'
import { StageAndSpan, Story } from './work-parts.js'
import { currentStage, lastStage } from './work-stages.js'
import { leadOf, leadState, projectOf, topOf, waitersOf } from './work-story.js'

const MOST_LINKS = 2
const MOST_BOTS = 4
const UNREPORTED = 'Not reported yet'

type Standing = Readonly<{ tone: Tone; word: string }>
/** One without an entity only says that its host doesn’t report it. */
type Related = Standing & Readonly<{ entity?: PreviewEntity; label: string }>

const NOBODY: Related = { label: UNREPORTED, tone: 'todo', word: 'Has it now' }

export type EntitySummary = Readonly<{
  kind?: string
  title: string
  state: Standing
  line?: ReactNode
  stages?: Readonly<{ at: number; last: number }>
  facts: readonly (readonly [label: string, value: ReactNode])[]
  related: readonly Related[]
  /** Where its button goes: a page here, or its own site. Missing where neither is known. */
  open?: Readonly<{ label: string; href?: string }>
  bot?: Target & Readonly<{ name: string }>
  freshness: Readonly<{ tone: Tone; text: string }>
}>

export const ENTITY_KINDS: Readonly<
  Record<PreviewEntity['kind'], { label: string; icon: IconName }>
> = {
  host: { label: 'Host', icon: 'hosts' },
  bot: { label: 'Bot', icon: 'bots' },
  work: { label: 'Work', icon: 'board' },
  issue: { label: 'Issue', icon: 'list' },
  'pull-request': { label: 'Pull request', icon: 'pullRequest' }
}

const HOST_STATES = {
  online: { tone: 'good', word: 'Live' },
  offline: { tone: 'away', word: 'Can’t be reached' },
  revoked: { tone: 'quiet', word: 'Revoked' }
} as const satisfies Record<ReturnType<typeof hostState>, Standing>

const WORK_KINDS = { objective: 'Objective', task: 'Step', item: 'Work' } as const

const lastKnown = (at: string): string => {
  const time = Date.parse(at)
  return `Last known ${formatDay(time) === formatClock(time) ? `at ${formatClock(time)}` : ago(at)}`
}

/** What its host last said, and when. A page that lost its connection says that first. */
function freshnessOf(data: ConsoleData, machineId: string): EntitySummary['freshness'] {
  const { failed, readAt } = data.work
  if (failed && readAt !== null) {
    return { tone: 'away', text: `${lastKnown(stamp(readAt))}. This page isn’t connected` }
  }
  const host = data.hosts.body?.hosts.find((entry) => entry.machineId === machineId)
  const { isFresh, reportedAt } = hostWord(data, machineId)
  const heardAt = reportedAt ?? host?.lastHeardAt ?? null
  if (host === undefined) {
    return { tone: 'away', text: 'Its host is no longer listed' }
  }
  const name = hostLabel(host)
  if (hostState(host) === 'revoked') {
    return { tone: 'quiet', text: `${name} was revoked` }
  }
  if (heardAt === null) {
    return { tone: 'away', text: `${name} hasn’t been heard from yet` }
  }
  if (hostState(host) === 'offline') {
    return { tone: 'away', text: `${lastKnown(heardAt)}. ${name} can’t be reached` }
  }
  return isFresh || reportedAt === null
    ? { tone: 'good', text: `${name}, ${ago(heardAt)}` }
    : { tone: 'away', text: `${lastKnown(heardAt)} on ${name}` }
}

function relatedWork(data: ConsoleData, entry: WorkEntry, word: string): Related {
  return {
    entity: { kind: 'work', machineId: entry.machineId, id: entry.id },
    label: entry.title,
    tone: leadState(data, entry).tone,
    word
  }
}

/** The bot that has it now, or had it last. */
function botOn(
  data: ConsoleData,
  entry: WorkEntry
): (Related & { bot: EntitySummary['bot'] }) | undefined {
  const { machineId, botId, state } = leadOf(data, entry)
  const view = botsOf(data).find((bot) => bot.machineId === machineId && bot.id === botId)
  return (
    view && {
      entity: { kind: 'bot', machineId, botId: view.id },
      label: view.name,
      tone: view.tone,
      word: state === 'planned' ? 'Comes next' : isClosed(entry) ? 'Had it last' : 'Has it now',
      bot: { machineId, id: view.id, name: view.name }
    }
  )
}

function workSummary(data: ConsoleData, entry: WorkEntry): EntitySummary {
  const stage = currentStage(data, entry)
  const lead = botOn(data, entry)
  const blocker = blockerOf(data, leadOf(data, entry))
  const first = blocker && topOf(data, blocker)
  const waiters = waitersOf(data, entry)
  const [waiter] = waiters
  const parts = [entry, ...tasksOf(data, entry)]
  const issues = parts.flatMap(({ issue, machineId, id }): Related[] =>
    issue === undefined
      ? []
      : [
          {
            entity: { kind: 'issue', machineId, id },
            label: issue.title ?? 'Not read yet',
            tone: 'todo',
            word: shortKey(issue.key)
          }
        ]
  )
  const pullRequests = parts.flatMap(({ pullRequests: linked = [], machineId, id }) =>
    linked.map((pr): Related => ({
      entity: { kind: 'pull-request', machineId, id, url: pr.url },
      label: pr.title ?? pr.ref,
      tone: standing(pr).tone,
      word: shortKey(pr.ref)
    }))
  )
  return {
    kind: WORK_KINDS[entry.kind],
    title: entry.title,
    state: leadState(data, entry),
    line: <Story entry={entry} />,
    ...(stage === undefined
      ? {}
      : { stages: { at: stage, last: lastStage(data, entry) ?? stage } }),
    facts: [
      ['Stage', stage === undefined ? UNREPORTED : <StageAndSpan key="stage" entry={entry} />],
      ['Project', projectOf(data, entry) ?? UNREPORTED]
    ],
    related: [
      lead ?? NOBODY,
      ...(first === undefined || first.id === entry.id
        ? []
        : [relatedWork(data, first, 'Goes first')]),
      ...(waiter === undefined
        ? []
        : [
            relatedWork(
              data,
              waiter,
              waiters.length > 1 ? `Waits, with ${waiters.length - 1} more` : 'Waits for this'
            )
          ]),
      ...issues.slice(0, MOST_LINKS),
      ...pullRequests.slice(0, MOST_LINKS)
    ],
    open: { label: 'Open' },
    bot: lead?.bot,
    freshness: freshnessOf(data, entry.machineId)
  }
}

const ISSUE_TONES = {
  backlog: 'todo',
  unstarted: 'todo',
  started: 'working',
  completed: 'done',
  canceled: 'quiet'
} as const satisfies Record<string, Tone>

function issueSummary(data: ConsoleData, entry: WorkEntry): EntitySummary | null {
  const { issue } = entry
  if (issue === undefined) {
    return null
  }
  const { key, title, url, state, readAt } = issue
  const host = freshnessOf(data, entry.machineId)
  const lead = botOn(data, entry)
  const tool = toolOf(issue)
  return {
    kind: `${tool} issue`,
    title: title ?? key,
    state: {
      tone: state?.type === undefined ? 'todo' : ISSUE_TONES[state.type],
      word: state?.name ?? 'Not read yet'
    },
    facts: [
      ['Number', key],
      ['Project', projectOf(data, entry) ?? UNREPORTED]
    ],
    related: [relatedWork(data, topOf(data, entry), 'Worked on here'), lead ?? NOBODY],
    ...(url === undefined ? {} : { open: { label: openIn(tool), href: url } }),
    freshness:
      host.tone === 'good' && readAt !== undefined
        ? {
            tone: 'good',
            text: `${tool}, read by ${machineLabel(data, entry.machineId)} ${ago(stamp(readAt))}`
          }
        : host
  }
}

function pullRequestSummary(
  data: ConsoleData,
  entry: WorkEntry,
  url: string
): EntitySummary | null {
  const pr = entry.pullRequests?.find((one) => one.url === url)
  if (pr === undefined) {
    return null
  }
  const { tone, words } = standing(pr)
  const lead = botOn(data, entry)
  return {
    title: pr.title ?? pr.ref,
    state: { tone, word: words },
    facts: [
      ['Number', pr.ref],
      ...pullRequestFacts(pr).map(({ label, word }) => [label, word] as const)
    ],
    related: [relatedWork(data, topOf(data, entry), 'Worked on here'), lead ?? NOBODY],
    open: { label: 'Open on GitHub', href: url },
    freshness:
      pr.readAt === undefined
        ? { tone: 'away', text: 'Not read from GitHub yet' }
        : {
            tone: 'good',
            text: `GitHub, read by ${machineLabel(data, entry.machineId)} ${ago(stamp(pr.readAt))}`
          }
  }
}

function hostSummary(data: ConsoleData, machineId: string): EntitySummary | null {
  const host = data.hosts.body?.hosts.find((entry) => entry.machineId === machineId)
  if (host === undefined) {
    return null
  }
  const bots = botsOf(data).filter((bot) => bot.machineId === machineId)
  const working = bots.filter(
    ({ tone, word }) => tone === 'working' || word === 'Was working'
  ).length
  const isAway = hostState(host) === 'offline'
  const held =
    data.deliveries.body?.machines.find((entry) => entry.machineId === machineId)?.openCount ?? 0
  return {
    title: hostLabel(host),
    state: HOST_STATES[hostState(host)],
    ...(isAway
      ? {
          line:
            held === 0
              ? 'Anything you send waits here until it is back, for up to a day.'
              : `${spelled(held)} ${held === 1 ? 'event' : 'events'} and anything you send wait here until it is back, ` +
                'for up to a day.'
        }
      : {}),
    facts: [
      ['Kairo', host.orcaVersion ?? UNREPORTED],
      [
        'Bots',
        `${bots.length}, ${working} ${isAway ? (working === 1 ? 'was ' : 'were ') : ''}working`
      ],
      ...(host.ownerName === null ? [] : [['Connected by', host.ownerName] as const])
    ],
    related: bots.slice(0, MOST_BOTS).map(({ id, name, tone, word }) => ({
      entity: { kind: 'bot', machineId, botId: id },
      label: name,
      tone,
      word
    })),
    open: { label: 'Open' },
    freshness: freshnessOf(data, machineId)
  }
}

function botSummary(data: ConsoleData, machineId: string, botId: string): EntitySummary | null {
  const view = botsOf(data).find((bot) => bot.machineId === machineId && bot.id === botId)
  if (view === undefined) {
    return null
  }
  const { name, tone, word, bot } = view
  const [now] = openWorkOf(data, machineId, botId)
  const host = hostSummary(data, machineId)
  const label = machineLabel(data, machineId)
  const helpers = now?.steps ?? []
  const busy = helpers.filter(({ state }) => state === 'working').length
  return {
    title: name,
    state: { tone, word },
    line: now?.title ?? bot?.purpose,
    facts: [
      ['Runs on', bot === undefined ? label : `${agentName(bot.agent)}, ${label}`],
      ['Today', UNREPORTED],
      ...(helpers.length === 0
        ? []
        : [['Workers', `${busy} of ${helpers.length} working`] as const])
    ],
    related: [
      ...(now === undefined ? [] : [relatedWork(data, now, 'Works on this')]),
      ...(host === null
        ? []
        : [
            {
              entity: { kind: 'host', machineId } as const,
              label,
              tone: host.state.tone,
              word: host.state.tone === 'away' ? 'Away' : host.state.word
            }
          ]),
      ...(now === undefined
        ? []
        : [{ label: UNREPORTED, tone: 'todo', word: 'Gets it next' } as const])
    ],
    open: { label: 'Open' },
    bot: { machineId, id: botId, name },
    freshness: freshnessOf(data, machineId)
  }
}

/** What a card says about it, or null where it was removed or isn't shared with this person. */
export function summarizeEntity(data: ConsoleData, entity: PreviewEntity): EntitySummary | null {
  const { kind, machineId } = entity
  if (kind === 'host') {
    return hostSummary(data, machineId)
  }
  if (kind === 'bot') {
    return botSummary(data, machineId, entity.botId)
  }
  const entry = findWork(data, machineId, entity.id)
  if (entry === undefined) {
    return null
  }
  switch (kind) {
    case 'work':
      return workSummary(data, entry)
    case 'issue':
      return issueSummary(data, entry)
    case 'pull-request':
      return pullRequestSummary(data, entry, entity.url)
  }
}
