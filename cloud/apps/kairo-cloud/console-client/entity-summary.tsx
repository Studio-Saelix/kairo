import type { ReactNode } from 'react'
import { BotState, HostState, hostAbout } from './cloud-pages.js'
import {
  hostLabel,
  hostState,
  machineLabel,
  type ConsoleData,
  type Host,
  type Resource,
  type ResourceName
} from './console-data.js'
import type { IconName, Tone } from './console-icons.js'
import { agentName, count, formatClock, formatWhen } from './console-text.js'
import type { PreviewEntity } from './entity-mention.js'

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
  bot: { label: 'Bot', icon: 'bots' }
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
          host.lastPollAt === null
            ? 'It has not asked for work yet'
            : `Last heard from ${formatWhen(host.lastPollAt).toLowerCase()}`
      }
    case 'online':
      return {
        tone: 'good',
        text: host.lastPollAt === null ? 'Connected' : `Asked for work ${formatWhen(host.lastPollAt).toLowerCase()}`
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

export function summarizeEntity(data: ConsoleData, entity: PreviewEntity): EntitySummary | null {
  const read = entity.kind === 'host' ? data.hosts : data.bots
  switch (entity.kind) {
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
