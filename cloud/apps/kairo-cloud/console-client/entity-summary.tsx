import type { ReactNode } from 'react'
import { BotState, HostState, hostAbout } from './cloud-pages.js'
import {
  hostLabel,
  hostState,
  machineLabel,
  type ConsoleData,
  type Host,
  type Resource,
  type ResourceName,
  type WorkEntry
} from './console-data.js'
import { State, type IconName, type Tone } from './console-icons.js'
import { agentName, count, formatClock, formatWhen } from './console-text.js'
import type { PreviewEntity } from './entity-mention.js'
import { PullRequestState, pullRequestFacts } from './pull-requests.js'
import { blockerOf, findWork, hostWord, isClosed, ownerLabel, stamp } from './work-data.js'
import { WorkState, WorkTime } from './work-parts.js'

const MAX_RELATED = 4

export type Related = Readonly<{ entity: PreviewEntity; label: string; state: ReactNode }>

export type EntitySummary = Readonly<{
  title: string
  about: string
  state: ReactNode
  facts: readonly (readonly [label: string, value: ReactNode])[]
  related: readonly Related[]
  freshness: Readonly<{ tone: Tone; text: string }>
}>

export const ENTITY_KINDS: Readonly<
  Record<PreviewEntity['kind'], { label: string; icon: IconName }>
> = {
  host: { label: 'Host', icon: 'hosts' },
  bot: { label: 'Bot', icon: 'bots' },
  work: { label: 'Work', icon: 'work' },
  'pull-request': { label: 'Pull request', icon: 'pullRequest' }
}

function hostFreshness(host: Host | undefined): EntitySummary['freshness'] {
  if (host === undefined) {
    return { tone: 'away', text: 'Its host is no longer listed' }
  }
  switch (hostState(host)) {
    case 'revoked':
      return { tone: 'quiet', text: `${hostLabel(host)} was revoked` }
    case 'offline':
      return {
        tone: 'away',
        text:
          host.lastHeardAt === null
            ? 'It has not been heard from yet'
            : `Last heard from ${formatWhen(host.lastHeardAt).toLowerCase()}`
      }
    case 'online':
      return {
        tone: 'good',
        text: host.lastHeardAt === null ? 'Connected' : `Heard from ${formatWhen(host.lastHeardAt).toLowerCase()}`
      }
  }
}

function readFreshness(resource: Resource<ResourceName>): EntitySummary['freshness'] {
  const at = resource.readAt === null ? '' : ` at ${formatClock(resource.readAt)}`
  return resource.failed
    ? { tone: 'away', text: `Last read${at}, and not since` }
    : { tone: 'good', text: `Kairo Cloud${at}` }
}

function hostOf(data: ConsoleData, machineId: string): Host | undefined {
  return data.hosts.body?.hosts.find((entry) => entry.machineId === machineId)
}

function relatedHost(data: ConsoleData, machineId: string): Related[] {
  const host = hostOf(data, machineId)
  return host === undefined
    ? []
    : [{ entity: { kind: 'host', machineId }, label: hostLabel(host), state: <HostState host={host} /> }]
}

function relatedWork(entry: WorkEntry): Related {
  return {
    entity: { kind: 'work', machineId: entry.machineId, id: entry.id },
    label: entry.title,
    state: <WorkState entry={entry} />
  }
}

export function summarizeEntity(data: ConsoleData, entity: PreviewEntity): EntitySummary | null {
  const read = { host: data.hosts, bot: data.bots, work: data.work, 'pull-request': data.work }[entity.kind]
  switch (entity.kind) {
    case 'work': {
      const entry = findWork(data, entity.machineId, entity.id)
      if (entry === undefined) {
        return null
      }
      const { isFresh, reportedAt } = hostWord(data, entry.machineId)
      const waits = blockerOf(data, entry)
      const parent =
        entry.parentId === undefined ? undefined : findWork(data, entry.machineId, entry.parentId)
      return {
        title: entry.title,
        about: `${parent?.title ?? ownerLabel(data, entry)}, on ${machineLabel(data, entry.machineId)}`,
        state: <WorkState entry={entry} />,
        facts: [
          [isClosed(entry) ? 'Closed' : 'Last change', <WorkTime key="time" entry={entry} />],
          ...(entry.waitsFor === undefined ? [] : ([['Waits for', entry.waitsFor]] as const))
        ],
        related: [
          ...(waits === undefined ? [] : [relatedWork(waits)]),
          ...relatedHost(data, entry.machineId)
        ],
        freshness:
          read.failed || reportedAt === null
            ? readFreshness(read)
            : {
                tone: isFresh ? 'good' : 'away',
                text: `${isFresh ? 'Confirmed' : 'Last known'} ${formatWhen(reportedAt).toLowerCase()}`
              }
      }
    }
    case 'pull-request': {
      const entry = findWork(data, entity.machineId, entity.id)
      const pr = entry?.pullRequests?.find((one) => one.url === entity.url)
      if (entry === undefined || pr === undefined) {
        return null
      }
      return {
        title: pr.title ?? pr.ref,
        about: pr.title === undefined ? 'Its title hasn’t been read yet' : pr.ref,
        state: <PullRequestState pr={pr} />,
        facts: pullRequestFacts(pr).map(({ label, tone, word }) => [
          label,
          <State key={label} tone={tone}>
            {word}
          </State>
        ]),
        related: [relatedWork(entry)],
        freshness:
          pr.readAt === undefined
            ? { tone: 'away', text: 'Not read from GitHub yet' }
            : { tone: 'quiet', text: `Read from GitHub ${formatWhen(stamp(pr.readAt)).toLowerCase()}` }
      }
    }
    case 'host': {
      const host = hostOf(data, entity.machineId)
      if (host === undefined) {
        return null
      }
      const bots = data.bots.body?.bots.filter((bot) => bot.machineId === host.machineId) ?? []
      const queue = data.deliveries.body?.machines.find((entry) => entry.machineId === host.machineId)
      return {
        title: hostLabel(host),
        about: hostAbout(host),
        state: <HostState host={host} />,
        facts: [
          ['Bots', bots.length],
          ...(queue === undefined
            ? []
            : ([
                ['Events waiting', queue.openCount],
                ['Expired in 24 h', queue.expiredLast24h]
              ] as const))
        ],
        related: bots.slice(0, MAX_RELATED).map((bot) => ({
          entity: { kind: 'bot', machineId: bot.machineId, botId: bot.botId },
          label: bot.name,
          state: <BotState bot={bot} />
        })),
        freshness: read.failed ? readFreshness(read) : hostFreshness(host)
      }
    }
    case 'bot': {
      const bot = data.bots.body?.bots.find(
        (entry) => entry.machineId === entity.machineId && entry.botId === entity.botId
      )
      if (bot === undefined) {
        return null
      }
      return {
        title: bot.name,
        about: bot.purpose || `${agentName(bot.agent)} on ${machineLabel(data, bot.machineId)}`,
        state: <BotState bot={bot} />,
        facts: [
          ['Agent', agentName(bot.agent)],
          ['Workspaces', bot.workspaceCount],
          ['Shared with', bot.shareCount === 0 ? 'Nobody' : count(bot.shareCount, 'person', 'people')]
        ],
        related: relatedHost(data, bot.machineId),
        freshness: read.failed ? readFreshness(read) : hostFreshness(hostOf(data, bot.machineId))
      }
    }
  }
}
