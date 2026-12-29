import {
  artifactLabel,
  countedHosts,
  hostLabel,
  hostState,
  type ConsoleData,
  type Selection
} from './console-data.js'
import type { Tone } from './console-icons.js'
import { ago, count, formatDay, formatSpan, formatUntil } from './console-text.js'
import { slowestStage } from './work-stages.js'
import { openWork } from './work-story.js'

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
  const slowest = slowestStage(data, openWork(data, ''))
  if (slowest !== undefined) {
    notices.push({
      key: 'slowest',
      tone: 'wait',
      title: `${slowest.name} holds up ${count(slowest.waiting, 'objective')}`,
      detail: `Longest wait ${formatSpan(slowest.longestWait)}`
    })
  }
  const backlog = data.deliveries.body?.machines ?? []
  for (const host of countedHosts(data) ?? []) {
    const queue = backlog.find((entry) => entry.machineId === host.machineId)
    const waiting = queue?.openCount ?? 0
    const selection: Selection = { kind: 'host', machineId: host.machineId }
    if (hostState(host) === 'offline') {
      notices.push({
        key: `offline/${host.machineId}`,
        tone: 'away',
        title:
          host.lastHeardAt === null
            ? `${hostLabel(host)} has not been heard from yet`
            : `${hostLabel(host)} has been away since ${formatDay(Date.parse(host.lastHeardAt))}`,
        detail:
          waiting === 0
            ? 'Nothing waits for it'
            : `${count(waiting, 'event waits', 'events wait')} for it`,
        selection
      })
    } else if (queue?.oldestOpenAt && now - Date.parse(queue.oldestOpenAt) > SLOW_DELIVERY_MS) {
      notices.push({
        key: `slow/${host.machineId}`,
        tone: 'warn',
        title: `${count(waiting, 'event waits', 'events wait')} on ${hostLabel(host)}`,
        detail: `The oldest came ${ago(queue.oldestOpenAt)}.`,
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
