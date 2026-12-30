import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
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
import type { Target } from './console-routes.js'
import type { ConsoleActionRow } from '../src/actions/console-action-store.js'
import type { ReportingHost, WorkRow as StoredWorkRow } from '../src/work/work-store.js'

export type Wire<T> = T extends Date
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
type Backlog = Wire<DeliveryBacklogRow>
export type Delivery = Wire<DeliveryOutcomeRow>
export type WorkRow = Wire<StoredWorkRow>
export type AutomationEntry = Extract<WorkRow, { kind: 'automation' }>
export type WorkEntry = Exclude<WorkRow, { kind: 'bot' | 'automation' }>
export type Artifact = Wire<ConsoleArtifactRow> & { publicUrl: string }

type ResourceBodies = {
  hosts: { limit: number; hosts: Host[] }
  bots: { bots: Bot[]; triggers: Trigger[] }
  github: { links: Wire<GitHubLinkRow>[]; installations: Installation[] }
  deliveries: { limit: number; machines: Backlog[]; recent: Delivery[] }
  artifacts: { limit: number; summary: ArtifactSummary; artifacts: Artifact[] }
  audit: { limit: number; events: Wire<AuditRow>[] }
  readiness: { expectedMigration: number; readiness: Readiness }
  actions: { limit: number; actions: Wire<ConsoleActionRow>[] }
  work: { limit: number; hosts: Wire<ReportingHost>[]; records: WorkRow[] }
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
  'work',
  'actions',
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
  const asked = useRef<Partial<Record<ResourceName, number>>>({})

  const read = useCallback(async (name: ResourceName) => {
    const turn = (asked.current[name] ?? 0) + 1
    asked.current[name] = turn
    // Reads overlap when a change arrives mid-read; an older answer must not replace a newer one.
    const put = (change: Partial<Resource<ResourceName>>): void => {
      if (asked.current[name] === turn) {
        setData((current) => ({ ...current, [name]: { ...current[name], ...change } }))
      }
    }
    try {
      const response = await fetch(`/admin/api/${name}`, {
        headers: { accept: 'application/json' }
      })
      if (response.status === 401) {
        window.location.assign('/admin/login')
        return
      }
      if (!response.ok) {
        throw new Error(String(response.status))
      }
      const body = await response.json()
      put({ body, readAt: Date.now(), failed: false })
    } catch {
      put({ failed: true })
    }
  }, [])

  const refresh = useCallback(async () => {
    lastRefresh.current = Date.now()
    await Promise.all(NAMES.filter((name) => operator || name !== 'readiness').map(read))
  }, [operator, read])

  useEffect(() => {
    const refreshWhenDue = (): void => {
      if (
        document.visibilityState === 'visible' &&
        Date.now() - lastRefresh.current >= REFRESH_MS
      ) {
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

  useLiveWork(
    useCallback(() => void Promise.all((['work', 'actions', 'hosts'] as const).map(read)), [read])
  )

  return { data, refresh }
}

// The stream says only that work changed. It opens with one such word, so a page that was away or
// lost its connection reads what it missed. The minute's refresh still runs where it can't open.
function useLiveWork(onChange: () => void): void {
  const isVisible = useSyncExternalStore(
    followVisibility,
    () => document.visibilityState === 'visible'
  )
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!isVisible) {
      return
    }
    const source = new EventSource('/admin/api/live')
    source.addEventListener('work', onChange)
    // The browser reopens a lost connection itself, but not one that the server refused.
    const timer = window.setInterval(() => {
      if (source.readyState === EventSource.CLOSED) {
        setAttempt((count) => count + 1)
      }
    }, REFRESH_MS)
    return () => {
      window.clearInterval(timer)
      source.close()
    }
  }, [attempt, isVisible, onChange])
}

function followVisibility(changed: () => void): () => void {
  document.addEventListener('visibilitychange', changed)
  return () => document.removeEventListener('visibilitychange', changed)
}

export type Selection =
  | { kind: 'work'; machineId: string; id: string }
  | { kind: 'host'; machineId: string }
  | { kind: 'bot'; machineId: string; botId: string }
  | { kind: 'automation'; machineId: string; id: string }
  | { kind: 'new-automation' }
  | { kind: 'pull'; machineId: string; workId: string; url: string }
  | { kind: 'new-pull'; machineId: string; workId: string }
  | { kind: 'issue'; machineId: string; workId: string }
  | { kind: 'new-issue' }
  | { kind: 'bot-settings'; machineId: string; botId: string }
  | { kind: 'add-computer' }
  | { kind: 'installation'; installationId: string }
  | { kind: 'delivery'; key: string }
  | { kind: 'artifact'; slug: string }

export type Viewer = Readonly<{
  email: string
  name: string
  team: string
  operator: boolean
  csrfToken: string
}>

export type ConsoleContextValue = Readonly<{
  viewer: Viewer
  data: ConsoleData
  refresh: () => Promise<void>
  selection: Selection | null
  /** Opens work or a bot on its page, and anything else beside the page. */
  select: (selection: Selection | null) => void
  openChat: (bot: Target) => void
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

/** The computers to count: still joined, and running work rather than only showing another host's. */
export function countedHosts(data: ConsoleData): Host[] | undefined {
  return data.hosts.body?.hosts.filter((host) => hostState(host) !== 'revoked' && host.runsWork)
}

export function machineLabel(data: ConsoleData, machineId: string): string {
  const host = data.hosts.body?.hosts.find((entry) => entry.machineId === machineId)
  return host === undefined ? machineId : hostLabel(host)
}

export function artifactLabel(artifact: Artifact): string {
  return artifact.title ?? artifact.originalFileName ?? artifact.slug
}

export function deliveryKey(delivery: Delivery): string {
  return [delivery.machineId, delivery.conversationKey, delivery.kind, delivery.createdAt].join(
    '\n'
  )
}
