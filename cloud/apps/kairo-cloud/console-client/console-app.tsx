import {
  StrictMode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArtifactsPage,
  AuditPage,
  ConnectorsPage,
  DeliveriesPage,
  HostsPage
} from './cloud-pages.js'
import {
  ConsoleContext,
  hostLabel,
  hostState,
  useConsoleData,
  type ConsoleContextValue,
  type Selection,
  type Viewer
} from './console-data.js'
import { Glyph, Icon, KairoMark, type IconName } from './console-icons.js'
import { AREA_LABELS, PAGES, PHONE_TABS, RAIL_AREAS, usePage, type Page } from './console-routes.js'
import { DetailsPanel } from './details-panel.js'
import { OverviewPage } from './overview-page.js'
import { ProfileItems, ProfileMenu } from './profile-menu.js'
import { SearchPalette } from './search-palette.js'
import { AccountPage, AppearancePage } from './settings-pages.js'
import { DEFAULT_LOOK, paintLook, type Look } from './sky-themes.js'
import './console.css'

const LOOK_KEY = 'kairo-cloud-look'
const SIDEBAR_KEY = 'kairo-cloud-sidebar'
const ROOMY_WIDTH = 1000
const MOD = /Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘' : 'Ctrl'

function readStored(key: string): unknown {
  try {
    return JSON.parse(window.localStorage.getItem(key) ?? 'null')
  } catch {
    return null
  }
}

function store(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Private windows can refuse storage; the choice then lasts for this visit.
  }
}

function useLook(): [Look, (change: Partial<Look>) => void] {
  const [look, setLook] = useState<Look>(() => ({
    ...DEFAULT_LOOK,
    ...(readStored(LOOK_KEY) as Partial<Look> | null)
  }))
  useLayoutEffect(() => {
    paintLook(look)
    const repaint = (): void => paintLook(look)
    const scheme = window.matchMedia('(prefers-color-scheme: dark)')
    scheme.addEventListener('change', repaint)
    const hourly = look.followHour ? window.setInterval(repaint, 60_000) : undefined
    return () => {
      scheme.removeEventListener('change', repaint)
      window.clearInterval(hourly)
    }
  }, [look])
  const change = useCallback((next: Partial<Look>) => {
    setLook((current) => {
      const changed = { ...current, ...next }
      store(LOOK_KEY, changed)
      return changed
    })
  }, [])
  return [look, change]
}

function SidebarItem({
  icon,
  label,
  detail,
  current,
  onOpen
}: {
  icon: ReactNode
  label: string
  detail?: ReactNode
  current: boolean
  onOpen: () => void
}): ReactNode {
  return (
    <button type="button" className="side-item" aria-current={current ? 'true' : undefined} onClick={onOpen}>
      {icon}
      <span>{label}</span>
      {detail}
    </button>
  )
}

function Sidebar({ page, console }: { page: Page; console: ConsoleContextValue }): ReactNode {
  const { data, go, select, selection } = console
  const pages = PAGES.filter((entry) => entry.area === page.area)
  const groups = [...new Set(pages.map((entry) => entry.group))]
  const hosts = data.hosts.body?.hosts.filter((host) => hostState(host) !== 'revoked') ?? []
  const bots = data.bots.body?.bots ?? []
  const away = hosts.filter((host) => hostState(host) === 'offline').length
  const waiting = data.deliveries.body?.machines.reduce((sum, machine) => sum + machine.openCount, 0) ?? 0
  const details: Record<string, string> = {
    '/admin/hosts': away > 0 ? `${away} away` : '',
    '/admin/deliveries': waiting > 0 ? String(waiting) : ''
  }
  return (
    <>
      {groups.map((group) => (
        <div key={group ?? 'top'}>
          {group !== undefined && <h2>{group}</h2>}
          {pages
            .filter((entry) => entry.group === group)
            .map((entry) => (
              <SidebarItem
                key={entry.path}
                icon={<Icon name={entry.icon} size={16} />}
                label={entry.label}
                detail={details[entry.path] ? <small>{details[entry.path]}</small> : undefined}
                current={entry.path === page.path}
                onOpen={() => go(entry.path)}
              />
            ))}
        </div>
      ))}
      {page.area === 'overview' && hosts.length > 0 && (
        <div>
          <h2>Hosts</h2>
          {hosts.slice(0, 8).map((host) => (
            <SidebarItem
              key={host.machineId}
              icon={<Glyph tone={host.online ? 'good' : 'away'} />}
              label={hostLabel(host)}
              detail={host.online ? undefined : <span className="visually-hidden">, offline</span>}
              current={selection?.kind === 'host' && selection.machineId === host.machineId}
              onOpen={() => select({ kind: 'host', machineId: host.machineId })}
            />
          ))}
        </div>
      )}
      {page.area === 'overview' && bots.length > 0 && (
        <div>
          <h2>Bots</h2>
          {bots.slice(0, 12).map((bot) => (
            <SidebarItem
              key={`${bot.machineId}/${bot.botId}`}
              icon={
                <span className="monogram" aria-hidden="true">
                  {bot.name.slice(0, 2)}
                </span>
              }
              label={bot.name}
              detail={bot.paused ? <small>Paused</small> : undefined}
              current={
                selection?.kind === 'bot' &&
                selection.machineId === bot.machineId &&
                selection.botId === bot.botId
              }
              onOpen={() => select({ kind: 'bot', machineId: bot.machineId, botId: bot.botId })}
            />
          ))}
          {bots.length > 12 && (
            <SidebarItem
              icon={<Icon name="more" size={16} />}
              label={`All ${bots.length} bots`}
              current={false}
              onOpen={() => go('/admin/hosts')}
            />
          )}
        </div>
      )}
    </>
  )
}

function RailButton({
  icon,
  label,
  current,
  expanded,
  onOpen
}: {
  icon: IconName
  label: string
  current: boolean
  expanded?: boolean
  onOpen: () => void
}): ReactNode {
  return (
    <button
      type="button"
      className="rail-button"
      title={label}
      aria-current={current ? 'page' : undefined}
      aria-expanded={expanded}
      onClick={onOpen}
    >
      <Icon name={icon} size={19} />
      <span>{label}</span>
    </button>
  )
}

function App({ viewer }: { viewer: Viewer }): ReactNode {
  const { page, go: openPath } = usePage()
  const { data, refresh } = useConsoleData(viewer.operator)
  const [look, changeLook] = useLook()
  const [sidebar, setSidebar] = useState(() => {
    const stored = readStored(SIDEBAR_KEY)
    return typeof stored === 'boolean' ? stored : window.innerWidth >= ROOMY_WIDTH
  })
  const [selection, setSelection] = useState<Selection | null>(null)
  const [searching, setSearching] = useState(false)
  const [more, setMore] = useState(false)
  const [message, setMessage] = useState('')
  const main = useRef<HTMLElement>(null)
  const returnFocus = useRef<Element | null>(null)

  const toggleSidebar = useCallback(() => {
    setSidebar((open) => {
      store(SIDEBAR_KEY, !open)
      return !open
    })
  }, [])
  const select = useCallback((next: Selection | null) => {
    if (next !== null) {
      setSelection((current) => {
        if (current === null) returnFocus.current = document.activeElement
        return next
      })
      return
    }
    setSelection(null)
    const target = returnFocus.current
    returnFocus.current = null
    if (target instanceof HTMLElement) target.focus({ preventScroll: true })
  }, [])
  const go = useCallback(
    (path: string) => {
      setSelection(null)
      setMore(false)
      returnFocus.current = null
      openPath(path)
      main.current?.focus({ preventScroll: true })
    },
    [openPath]
  )
  const signOut = useCallback(async () => {
    const response = await fetch('/admin/sign-out', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'x-kairo-csrf': viewer.csrfToken }
    }).catch(() => null)
    if (response?.ok || response?.status === 401) window.location.assign('/admin/login')
    else setMessage('Could not sign out. Try again.')
  }, [viewer])

  useEffect(() => {
    if (main.current) main.current.scrollTop = 0
  }, [page])

  useEffect(() => {
    if (message === '') return
    const timer = window.setTimeout(() => setMessage(''), 6000)
    return () => window.clearTimeout(timer)
  }, [message])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const withMod = (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey
      if (withMod && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setSearching(true)
      } else if (withMod && event.key.toLowerCase() === 'b') {
        event.preventDefault()
        toggleSidebar()
      } else if (event.key === 'Escape' && !searching) {
        if (more) setMore(false)
        else if (selection !== null) select(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [more, searching, select, selection, toggleSidebar])

  const context = useMemo<ConsoleContextValue>(
    () => ({ viewer, data, refresh, selection, select, go, announce: setMessage }),
    [viewer, data, refresh, selection, select, go]
  )
  const areaLabel = AREA_LABELS[page.area]
  const hosts = data.hosts.body?.hosts.filter((host) => hostState(host) !== 'revoked') ?? []
  const online = hosts.filter((host) => host.online).length
  const signOutNow = (): void => void signOut()

  return (
    <ConsoleContext value={context}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <div className="sky" aria-hidden="true" />
      <div className="frame" data-sidebar={sidebar} data-details={selection !== null}>
        <nav className="rail" aria-label="Areas">
          <div className="rail-mark">
            <KairoMark />
          </div>
          <div className="rail-areas">
            {RAIL_AREAS.map((entry) => (
              <RailButton
                key={entry.key}
                icon={entry.icon}
                label={entry.label}
                current={entry.key === page.area}
                onOpen={() => {
                  if (entry.key !== page.area) go(entry.path)
                  else if (!sidebar) toggleSidebar()
                }}
              />
            ))}
          </div>
          <div className="rail-tabs">
            {PAGES.filter((entry) => PHONE_TABS.includes(entry.path)).map((entry) => (
              <RailButton
                key={entry.path}
                icon={entry.icon}
                label={entry.title}
                current={entry.path === page.path}
                onOpen={() => go(entry.path)}
              />
            ))}
            <RailButton
              icon="more"
              label="More"
              current={!PHONE_TABS.includes(page.path)}
              expanded={more}
              onOpen={() => setMore(!more)}
            />
          </div>
          <ProfileMenu page={page} onSignOut={signOutNow} />
        </nav>
        <aside className="sidebar" aria-label={areaLabel} inert={!sidebar}>
          <div className="sidebar-inner">
            <div className="sidebar-head">
              <strong>{areaLabel}</strong>
              <button
                type="button"
                className="icon-button"
                aria-label="Fold the sidebar"
                title={`Fold, ${MOD} B`}
                onClick={toggleSidebar}
              >
                <Icon name="sidebar" />
              </button>
            </div>
            <div className="sidebar-list">
              <Sidebar page={page} console={context} />
            </div>
          </div>
        </aside>
        <div className="middle pane">
          <div className="top-bar">
            {!sidebar && (
              <button
                type="button"
                className="icon-button sidebar-opener"
                aria-label="Open the sidebar"
                title={`Sidebar, ${MOD} B`}
                onClick={toggleSidebar}
              >
                <Icon name="sidebar" />
              </button>
            )}
            <p className="crumb">
              <span>{areaLabel}</span>
              <Icon name="chevron" size={14} />
              <strong>{page.label}</strong>
            </p>
            {hosts.length > 0 && (
              <button type="button" className="reach" onClick={() => go('/admin/hosts')}>
                <Glyph tone={data.hosts.failed || online < hosts.length ? 'away' : 'good'} />
                {data.hosts.failed ? 'Not connected' : `${online} of ${hosts.length} online`}
              </button>
            )}
            <button
              type="button"
              className="icon-button"
              aria-label="Search"
              title={`Search, ${MOD} K`}
              onClick={() => setSearching(true)}
            >
              <Icon name="search" />
            </button>
          </div>
          <main id="main" ref={main} tabIndex={-1}>
            <div className="page" key={page.path}>
              {page.path === '/admin' && <OverviewPage />}
              {page.path === '/admin/hosts' && <HostsPage />}
              {page.path === '/admin/connectors' && <ConnectorsPage />}
              {page.path === '/admin/deliveries' && <DeliveriesPage />}
              {page.path === '/admin/artifacts' && <ArtifactsPage />}
              {page.path === '/admin/audit' && <AuditPage />}
              {page.path === '/admin/account' && <AccountPage onSignOut={signOutNow} />}
              {page.path === '/admin/appearance' && <AppearancePage look={look} onChange={changeLook} />}
            </div>
          </main>
        </div>
        <aside className="details" aria-label="Details" inert={selection === null}>
          {selection !== null && <DetailsPanel selection={selection} />}
        </aside>
        {more && (
          <>
            <button type="button" className="scrim" aria-label="Close" onClick={() => setMore(false)} />
            <div className="more-sheet pane" role="group" aria-label="More">
              {PAGES.filter((entry) => entry.area === 'cloud' && !PHONE_TABS.includes(entry.path)).map(
                (entry) => (
                  <button
                    key={entry.path}
                    type="button"
                    aria-current={entry.path === page.path ? 'page' : undefined}
                    onClick={() => go(entry.path)}
                  >
                    <Icon name={entry.icon} size={16} />
                    {entry.title}
                  </button>
                )
              )}
              <ProfileItems page={page} onLeave={() => setMore(false)} onSignOut={signOutNow} />
            </div>
          </>
        )}
      </div>
      {searching && (
        <SearchPalette onClose={() => setSearching(false)} onToggleSidebar={toggleSidebar} />
      )}
      <p className={message === '' ? 'visually-hidden' : 'toast'} role="status">
        {message}
      </p>
    </ConsoleContext>
  )
}

function metaContent(name: string): string {
  return document.querySelector(`meta[name="${name}"]`)?.getAttribute('content') ?? ''
}

const root = document.getElementById('console-root')
if (root !== null) {
  createRoot(root).render(
    <StrictMode>
      <App
        viewer={{
          email: metaContent('console-email'),
          name: metaContent('console-name'),
          operator: metaContent('console-operator') === 'true',
          csrfToken: metaContent('csrf-token')
        }}
      />
    </StrictMode>
  )
}
