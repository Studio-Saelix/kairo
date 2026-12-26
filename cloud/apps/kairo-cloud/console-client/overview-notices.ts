import { artifactLabel, hostLabel, hostState, type ConsoleData, type Selection } from './console-data.js'
import type { Tone } from './console-icons.js'
import { count, formatUntil, formatWhen } from './console-text.js'
import { asOf, ownerLabel, topLevelWork, workState } from './work-data.js'

const EXPIRY_NOTICE_MS = 3 * 24 * 60 * 60 * 1000
const SLOW_DELIVERY_MS = 10 * 60 * 1000

type Notice = Readonly<{
  key: string
  tone: Tone
  title: string
  detail: string
  selection?: Selection
}>

export function noticesFrom(data: ConsoleData): Notice[] {
  const notices: Notice[] = []
  const now = Date.now()
  const backlog = data.deliveries.body?.machines ?? []
  for (const entry of topLevelWork(data).filter(({ state }) => state === 'needs_you')) {
    notices.push({
      key: `work/${entry.machineId}/${entry.id}`,
      tone: workState(data, entry).tone,
      title: entry.title,
      detail: `${ownerLabel(data, entry)} asks you something. ${asOf(data, entry)}.`,
      selection: { kind: 'work', machineId: entry.machineId, id: entry.id }
    })
  }
  for (const host of data.hosts.body?.hosts ?? []) {
    if (hostState(host) === 'revoked') {
      continue
    }
    const queue = backlog.find((entry) => entry.machineId === host.machineId)
    const waiting = queue?.openCount ?? 0
    const selection: Selection = { kind: 'host', machineId: host.machineId }
    if (hostState(host) === 'offline') {
      const last = host.lastHeardAt === null ? 'It has not been heard from yet.' : `Last heard from ${formatWhen(host.lastHeardAt).toLowerCase()}.`
      notices.push({
        key: `offline/${host.machineId}`,
        tone: 'away',
        title: `${hostLabel(host)} can’t be reached`,
        detail: waiting === 0 ? last : `${last} ${count(waiting, 'event waits', 'events wait')} for it.`,
        selection
      })
    } else if (queue?.oldestOpenAt && now - Date.parse(queue.oldestOpenAt) > SLOW_DELIVERY_MS) {
      notices.push({
        key: `slow/${host.machineId}`,
        tone: 'warn',
        title: `${count(waiting, 'event waits', 'events wait')} on ${hostLabel(host)}`,
        detail: `The oldest came ${formatWhen(queue.oldestOpenAt).toLowerCase()}.`,
        selection
      })
    }
    if (queue !== undefined && queue.expiredLast24h > 0) {
      notices.push({
        key: `expired/${host.machineId}`,
        tone: 'bad',
        title: `${count(queue.expiredLast24h, 'event')} expired on ${hostLabel(host)}`,
        detail: 'In the last 24 hours, before the host took them.',
        selection
      })
    }
  }
  for (const installation of data.github.body?.installations ?? []) {
    if (installation.suspendedAt === null) {
      continue
    }
    notices.push({
      key: `suspended/${installation.installationId}`,
      tone: 'bad',
      title: `GitHub suspended ${installation.targetLogin}`,
      detail: 'Its events no longer arrive. Lift the suspension on GitHub.',
      selection: { kind: 'installation', installationId: installation.installationId }
    })
  }
  for (const artifact of data.artifacts.body?.artifacts ?? []) {
    const left = Date.parse(artifact.expiresAt) - now
    if (left <= 0 || left > EXPIRY_NOTICE_MS) {
      continue
    }
    notices.push({
      key: `expires/${artifact.slug}`,
      tone: 'warn',
      title: `“${artifactLabel(artifact)}” expires soon`,
      detail: `${formatUntil(artifact.expiresAt)}, its page stops working.`,
      selection: { kind: 'artifact', slug: artifact.slug }
    })
  }
  return notices
}
