import type { ReactNode } from 'react'
import {
  hostState,
  machineLabel,
  useConsole,
  type Delivery,
  type Host,
  type Installation
} from './console-data.js'
import { State } from './console-icons.js'
import { count, formatExact, formatWhen, platformName } from './console-text.js'
import { mention } from './entity-mention.js'

// A host that can't be reached explains itself where it is named. One that is fine is only a name.
export function MachineName({ machineId }: { machineId: string }): ReactNode {
  const { data } = useConsole()
  const host = data.hosts.body?.hosts.find((entry) => entry.machineId === machineId)
  const name = machineLabel(data, machineId)
  return host === undefined || hostState(host) === 'online' ? (
    name
  ) : (
    <span {...mention({ kind: 'host', machineId })}>{name}</span>
  )
}

export function InstallationState({ installation }: { installation: Installation }): ReactNode {
  return installation.suspendedAt === null ? (
    <State tone="good">Connected</State>
  ) : (
    <State tone="bad">Suspended</State>
  )
}

export function DeliveryState({ delivery }: { delivery: Delivery }): ReactNode {
  return delivery.state === 'done' ? (
    <State tone="done">Done</State>
  ) : (
    <State tone="bad">Expired</State>
  )
}

export function Moment({ at, empty = 'Never' }: { at: string | null; empty?: string }): ReactNode {
  return at === null ? (
    <span className="quiet-text">{empty}</span>
  ) : (
    <time dateTime={at} title={formatExact(at)}>
      {formatWhen(at)}
    </time>
  )
}

export function hostAbout(host: Host): string {
  if (!host.runsWork) {
    return `${platformName(host.platform)}, only shows another host’s work`
  }
  return host.orcaVersion === null
    ? platformName(host.platform)
    : `${platformName(host.platform)}, Kairo ${host.orcaVersion}`
}

export function installationAbout(installation: Installation): string {
  const repositories = count(
    installation.repositories.length,
    'selected repository',
    'selected repositories'
  )
  return installation.repositorySelection === 'all'
    ? 'GitHub, all repositories'
    : `GitHub, ${repositories}`
}
