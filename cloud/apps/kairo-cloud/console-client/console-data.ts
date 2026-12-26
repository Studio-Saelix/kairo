import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import type { Readiness } from '../src/db/readiness.js'
import type {
  ArtifactSummary,
  AuditRow,
  BotRow,
  ConsoleArtifactRow,
  DeliveryBacklogRow,
  DeliveryOutcomeRow,
  GitHubInstallationRow,
  GitHubLinkRow,
  HostRow,
  TriggerRow
} from '../src/console/console-read-store.js'

type Wire<T> = T extends Date
  ? string
  : T extends readonly (infer Item)[]
    ? Wire<Item>[]
    : T extends object
      ? { [Key in keyof T]: Wire<T[Key]> }
      : T

export type Host = Wire<HostRow>
export type Bot = Wire<BotRow>
export type Trigger = Wire<TriggerRow>
export type Installation = Wire<GitHubInstallationRow>
export type Backlog = Wire<DeliveryBacklogRow>
export type Delivery = Wire<DeliveryOutcomeRow>
export type Artifact = Wire<ConsoleArtifactRow> & { publicUrl: string }

type ResourceBodies = {
  hosts: { limit: number; hosts: Host[] }
  bots: { bots: Bot[]; triggers: Trigger[] }
  github: { links: Wire<GitHubLinkRow>[]; installations: Installation[] }
  deliveries: { limit: number; machines: Backlog[]; recent: Delivery[] }
  artifacts: { limit: number; summary: ArtifactSummary; artifacts: Artifact[] }
  audit: { limit: number; events: Wire<AuditRow>[] }
  readiness: { expectedMigration: number; readiness: Readiness }
}

export type ResourceName = keyof ResourceBodies

// `body` outlives a failed refresh, so the page can keep showing it together with its age.
export type Resource<Name extends ResourceName> = Readonly<{
  body: ResourceBodies[Name] | null
  readAt: number | null
  failed: boolean
}>

export type ConsoleData = { [Name in ResourceName]: Resource<Name> }

const NAMES: readonly ResourceName[] = [
  'hosts',
  'bots',
  'github',
  'deliveries',
  'artifacts',
  'audit',
  'readiness'
]
const REFRESH_MS = 60_000
const UNREAD = { body: null, readAt: null, failed: false } as const

export function useConsoleData(operator: boolean): {
  data: ConsoleData
  refresh: () => Promise<void>
} {
  const [data, setData] = useState<ConsoleData>(
    () => Object.fromEntries(NAMES.map((name) => [name, UNREAD])) as ConsoleData
  )
  const lastRefresh = useRef(0)

  const read = useCallback(async (name: ResourceName) => {
    try {
      const response = await fetch(`/admin/api/${name}`, { headers: { accept: 'application/json' } })
      if (response.status === 401) {
        window.location.assign('/admin/login')
        return
      }
      if (!response.ok) {
        throw new Error(String(response.status))
      }
      const body = await response.json()
      setData((current) => ({ ...current, [name]: { body, readAt: Date.now(), failed: false } }))
    } catch {
      setData((current) => ({ ...current, [name]: { ...current[name], failed: true } }))
    }
  }, [])

  const refresh = useCallback(async () => {
    lastRefresh.current = Date.now()
    await Promise.all(NAMES.filter((name) => operator || name !== 'readiness').map(read))
  }, [operator, read])

  useEffect(() => {
    const refreshWhenDue = (): void => {
      if (document.visibilityState === 'visible' && Date.now() - lastRefresh.current >= REFRESH_MS) {
        void refresh()
      }
    }
    void refresh()
    const timer = window.setInterval(refreshWhenDue, REFRESH_MS / 4)
    document.addEventListener('visibilitychange', refreshWhenDue)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refreshWhenDue)
    }
  }, [refresh])

  return { data, refresh }
}

export type Selection =
  | { kind: 'host'; machineId: string }
  | { kind: 'bot'; machineId: string; botId: string }
  | { kind: 'installation'; installationId: string }
  | { kind: 'delivery'; key: string }
  | { kind: 'artifact'; slug: string }

export type Viewer = Readonly<{ email: string; name: string; operator: boolean; csrfToken: string }>

export type ConsoleContextValue = Readonly<{
  viewer: Viewer
  data: ConsoleData
  refresh: () => Promise<void>
  selection: Selection | null
  select: (selection: Selection | null) => void
  go: (path: string) => void
  announce: (message: string) => void
}>

export const ConsoleContext = createContext<ConsoleContextValue | null>(null)

export function useConsole(): ConsoleContextValue {
  const value = useContext(ConsoleContext)
  if (value === null) {
    throw new Error('useConsole needs a ConsoleContext')
  }
  return value
}

export function hostLabel(host: Host): string {
  return host.hostName ?? host.name ?? host.machineId
}

export function hostState(host: Host): 'online' | 'offline' | 'revoked' {
  if (host.revokedAt !== null) {
    return 'revoked'
  }
  return host.online ? 'online' : 'offline'
}

export function machineLabel(data: ConsoleData, machineId: string): string {
  const host = data.hosts.body?.hosts.find((entry) => entry.machineId === machineId)
  return host === undefined ? machineId : hostLabel(host)
}

export function artifactLabel(artifact: Artifact): string {
  return artifact.title ?? artifact.originalFileName ?? artifact.slug
}

export function deliveryKey(delivery: Delivery): string {
  return [delivery.machineId, delivery.conversationKey, delivery.kind, delivery.createdAt].join('\n')
}
