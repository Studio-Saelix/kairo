import { useCallback, useEffect, useState } from 'react'
import type { IconName } from './console-icons.js'

export type AreaKey =
  | 'overview'
  | 'inbox'
  | 'board'
  | 'bots'
  | 'automations'
  | 'insights'
  | 'cloud'
  | 'settings'
export type Page = Readonly<{
  path: string
  label: string
  title: string
  icon: IconName
  area: AreaKey
  group?: string
  /** Shows one thing, which its address names. It's reached through that thing, not from a menu. */
  isOfOne?: true
}>
type Area = Readonly<{ key: AreaKey; label: string; icon: IconName; path: string }>

export const RAIL_AREAS: readonly Area[] = [
  { key: 'overview', label: 'Overview', icon: 'overview', path: '/admin' },
  { key: 'inbox', label: 'Inbox', icon: 'inbox', path: '/admin/inbox' },
  { key: 'board', label: 'Board', icon: 'board', path: '/admin/board' },
  { key: 'bots', label: 'Bots', icon: 'bots', path: '/admin/bots' },
  { key: 'automations', label: 'Automations', icon: 'automations', path: '/admin/automations' },
  { key: 'insights', label: 'Insights', icon: 'insights', path: '/admin/insights' },
  { key: 'cloud', label: 'Cloud', icon: 'cloud', path: '/admin/hosts' }
]
/** The rest of the areas are under More on a phone. */
export const PHONE_AREAS = 4

export const areaLabel = (key: AreaKey): string =>
  RAIL_AREAS.find((area) => area.key === key)?.label ?? 'Settings'

/** Pages about the work itself, which the project picker narrows. */
export const hasProjects = (page: Page): boolean =>
  page.area !== 'cloud' && page.area !== 'settings'

export const PAGES: readonly Page[] = [
  { path: '/admin', label: 'Today', title: 'Overview', icon: 'overview', area: 'overview' },
  {
    path: '/admin/next',
    label: 'Up next',
    title: 'Up next',
    icon: 'automations',
    area: 'overview'
  },
  { path: '/admin/inbox', label: 'Everything', title: 'Inbox', icon: 'inbox', area: 'inbox' },
  { path: '/admin/board', label: 'By stage', title: 'Board', icon: 'board', area: 'board' },
  { path: '/admin/status', label: 'By status', title: 'By status', icon: 'list', area: 'board' },
  {
    path: '/admin/work',
    label: 'Objective',
    title: 'Objective',
    icon: 'board',
    area: 'board',
    isOfOne: true
  },
  { path: '/admin/bots', label: 'All bots', title: 'Bots', icon: 'bots', area: 'bots' },
  { path: '/admin/bot', label: 'Bot', title: 'Bot', icon: 'bots', area: 'bots', isOfOne: true },
  {
    path: '/admin/automations',
    label: 'All',
    title: 'Automations',
    icon: 'automations',
    area: 'automations'
  },
  {
    path: '/admin/insights',
    label: 'Overview',
    title: 'Insights',
    icon: 'insights',
    area: 'insights'
  },
  { path: '/admin/usage', label: 'Providers', title: 'Providers', icon: 'list', area: 'insights' },
  { path: '/admin/delivery', label: 'Delivery', title: 'Delivery', icon: 'goal', area: 'insights' },
  {
    path: '/admin/limits',
    label: 'Plan limits',
    title: 'Plan limits',
    icon: 'overview',
    area: 'insights'
  },
  {
    path: '/admin/hosts',
    label: 'Hosts',
    title: 'Hosts',
    icon: 'hosts',
    area: 'cloud',
    group: 'Reach'
  },
  {
    path: '/admin/connectors',
    label: 'Connectors',
    title: 'Connectors',
    icon: 'connectors',
    area: 'cloud',
    group: 'Reach'
  },
  {
    path: '/admin/deliveries',
    label: 'Deliveries',
    title: 'Deliveries',
    icon: 'deliveries',
    area: 'cloud',
    group: 'Reach'
  },
  {
    path: '/admin/artifacts',
    label: 'Artifacts',
    title: 'Artifacts',
    icon: 'artifacts',
    area: 'cloud',
    group: 'Shared'
  },
  {
    path: '/admin/people',
    label: 'People',
    title: 'People',
    icon: 'people',
    area: 'cloud',
    group: 'Safety'
  },
  {
    path: '/admin/audit',
    label: 'Audit',
    title: 'Audit',
    icon: 'audit',
    area: 'cloud',
    group: 'Safety'
  },
  {
    path: '/admin/account',
    label: 'Your account',
    title: 'Your account',
    icon: 'account',
    area: 'settings'
  },
  {
    path: '/admin/appearance',
    label: 'Appearance',
    title: 'Appearance',
    icon: 'appearance',
    area: 'settings'
  },
  { path: '/admin/alerts', label: 'Alerts', title: 'Alerts', icon: 'alerts', area: 'settings' },
  {
    path: '/admin/page-insight',
    label: 'Page insight',
    title: 'Page insight',
    icon: 'overview',
    area: 'settings'
  }
]

/** One bot or one piece of work, by the computer it is on. */
export type Target = Readonly<{ machineId: string; id: string }>

export const targetPath = (
  path: '/admin/work' | '/admin/bot' | '/admin/inbox',
  { machineId, id }: Target
): string => `${path}?${new URLSearchParams({ on: machineId, id }).toString()}`

export const isTarget = (target: Target | null, machineId: string, id: string): boolean =>
  target?.machineId === machineId && target.id === id

type Place = Readonly<{ page: Page; target: Target | null }>

function placeAt(address: string): Place {
  const { pathname, searchParams } = new URL(address, window.location.origin)
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  const page = PAGES.find((entry) => entry.path === path) ?? (PAGES[0] as Page)
  const machineId = searchParams.get('on')
  const id = searchParams.get('id')
  return { page, target: machineId && id ? { machineId, id } : null }
}

const here = (): string => window.location.pathname + window.location.search

export function usePlace(): Place & { address: string; go: (path: string) => void } {
  const [address, setAddress] = useState(here)
  useEffect(() => {
    const follow = (): void => setAddress(here())
    window.addEventListener('popstate', follow)
    return () => window.removeEventListener('popstate', follow)
  }, [])
  const go = useCallback((next: string) => {
    if (next !== here()) {
      window.history.pushState(null, '', next)
    }
    setAddress(next)
  }, [])
  const { page, target } = placeAt(address)
  useEffect(() => {
    document.title = `${page.title} · Kairo Cloud`
  }, [page])
  return { page, target, address, go }
}
