import { useCallback, useEffect, useState } from 'react'
import type { IconName } from './console-icons.js'

export type AreaKey = 'overview' | 'cloud' | 'settings'
export type Page = Readonly<{
  path: string
  label: string
  title: string
  icon: IconName
  area: AreaKey
  group?: string
}>

export const RAIL_AREAS: readonly {
  key: AreaKey
  label: string
  icon: IconName
  path: string
}[] = [
  { key: 'overview', label: 'Overview', icon: 'overview', path: '/admin' },
  { key: 'cloud', label: 'Cloud', icon: 'cloud', path: '/admin/hosts' }
]

export const AREA_LABELS: Readonly<Record<AreaKey, string>> = {
  overview: 'Overview',
  cloud: 'Cloud',
  settings: 'Settings'
}

export const PAGES: readonly Page[] = [
  { path: '/admin', label: 'Today', title: 'Overview', icon: 'overview', area: 'overview' },
  { path: '/admin/inbox', label: 'Inbox', title: 'Inbox', icon: 'inbox', area: 'overview' },
  { path: '/admin/board', label: 'Board', title: 'Board', icon: 'board', area: 'overview' },
  { path: '/admin/automations', label: 'Automations', title: 'Automations', icon: 'automations', area: 'overview' },
  { path: '/admin/hosts', label: 'Hosts', title: 'Hosts', icon: 'hosts', area: 'cloud', group: 'Reach' },
  { path: '/admin/connectors', label: 'Connectors', title: 'Connectors', icon: 'connectors', area: 'cloud', group: 'Reach' },
  { path: '/admin/deliveries', label: 'Deliveries', title: 'Deliveries', icon: 'deliveries', area: 'cloud', group: 'Reach' },
  { path: '/admin/artifacts', label: 'Artifacts', title: 'Artifacts', icon: 'artifacts', area: 'cloud', group: 'Shared' },
  { path: '/admin/audit', label: 'Audit', title: 'Audit', icon: 'audit', area: 'cloud', group: 'Safety' },
  { path: '/admin/account', label: 'Your account', title: 'Your account', icon: 'account', area: 'settings' },
  { path: '/admin/appearance', label: 'Appearance', title: 'Appearance', icon: 'appearance', area: 'settings' }
]

export const PHONE_TABS: readonly string[] = [
  '/admin',
  '/admin/inbox',
  '/admin/board',
  '/admin/hosts'
]

export function pageAt(path: string): Page {
  const normalized = path.length > 1 ? path.replace(/\/+$/, '') : path
  return PAGES.find((page) => page.path === normalized) ?? (PAGES[0] as Page)
}

export function usePage(): { page: Page; go: (path: string) => void } {
  const [path, setPath] = useState(window.location.pathname)
  useEffect(() => {
    const follow = (): void => setPath(window.location.pathname)
    window.addEventListener('popstate', follow)
    return () => window.removeEventListener('popstate', follow)
  }, [])
  const go = useCallback((next: string) => {
    if (next !== window.location.pathname) {
      window.history.pushState(null, '', next)
    }
    setPath(next)
  }, [])
  const page = pageAt(path)
  useEffect(() => {
    document.title = `${page.title} · Kairo Cloud`
  }, [page])
  return { page, go }
}
