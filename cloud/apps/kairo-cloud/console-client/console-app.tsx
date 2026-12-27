import {
  StrictMode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { createRoot } from 'react-dom/client'
import { readStored, store } from './browser-storage.js'
import { AutomationsPage } from './automations-page.js'
import { BoardPage } from './board-page.js'
import {
  ArtifactsPage,
  AuditPage,
  ConnectorsPage,
  DeliveriesPage,
  HostsPage
} from './cloud-pages.js'
import {
  ConsoleContext,
  useConsoleData,
  type ConsoleContextValue,
  type Selection,
  type Viewer
} from './console-data.js'
import { Icon } from './console-icons.js'
import { useLook } from './console-look.js'
import { Rail } from './console-rail.js'
import { PAGES, PHONE_TABS, usePage, type Page } from './console-routes.js'
import { SidebarPane } from './console-sidebar.js'
import { DetailsPanel } from './details-panel.js'
import { EntityPreview } from './entity-preview.js'
import { InboxPage } from './inbox-page.js'
import { OverviewPage } from './overview-page.js'
import { ProfileItems } from './profile-menu.js'
import { SearchPalette } from './search-palette.js'
import { AccountPage, AppearancePage } from './settings-pages.js'
import type { Look } from './sky-themes.js'
import { TopBar } from './top-bar.js'
import './console.css'

const SIDEBAR_KEY = 'kairo-cloud-sidebar'
const ROOMY_WIDTH = 1000

function PageBody({
  path,
  look,
  onLook,
  onSignOut
}: {
  path: string
  look: Look
  onLook: (change: Partial<Look>) => void
  onSignOut: () => void
}): ReactNode {
  switch (path) {
    case '/admin/board':
      return <BoardPage />
    case '/admin/inbox':
      return <InboxPage />
    case '/admin/automations':
      return <AutomationsPage />
    case '/admin/hosts':
      return <HostsPage />
    case '/admin/connectors':
      return <ConnectorsPage />
    case '/admin/deliveries':
      return <DeliveriesPage />
    case '/admin/artifacts':
      return <ArtifactsPage />
    case '/admin/audit':
      return <AuditPage />
    case '/admin/account':
      return <AccountPage onSignOut={onSignOut} />
    case '/admin/appearance':
      return <AppearancePage look={look} onChange={onLook} />
    default:
      return <OverviewPage />
  }
}

function MoreSheet({
  page,
  go,
  onClose,
  onSignOut
}: {
  page: Page
  go: (path: string) => void
  onClose: () => void
  onSignOut: () => void
}): ReactNode {
  const others = PAGES.filter((entry) => entry.area !== 'settings' && !PHONE_TABS.includes(entry.path))
  return (
    <>
      <button type="button" className="scrim" aria-label="Close" onClick={onClose} />
      <div className="more-sheet pane" role="group" aria-label="More">
        {others.map((entry) => (
          <button
            key={entry.path}
            type="button"
            aria-current={entry.path === page.path ? 'page' : undefined}
            onClick={() => go(entry.path)}
          >
            <Icon name={entry.icon} size={16} />
            {entry.title}
          </button>
        ))}
        <ProfileItems page={page} onLeave={onClose} onSignOut={onSignOut} />
      </div>
    </>
  )
}

// Escape closes the details, but never with something half written in them.
const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && target.type === 'text')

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
    store(SIDEBAR_KEY, !sidebar)
    setSidebar(!sidebar)
  }, [sidebar])
  const select = useCallback((next: Selection | null) => {
    setSelection(next)
    if (next !== null) {
      returnFocus.current ??= document.activeElement
      return
    }
    const target = returnFocus.current
    returnFocus.current = null
    if (target instanceof HTMLElement) {
      target.focus({ preventScroll: true })
    }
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
    if (response?.ok || response?.status === 401) {
      window.location.assign('/admin/login')
    } else {
      setMessage('Could not sign out. Try again.')
    }
  }, [viewer])

  useEffect(() => {
    if (main.current) {
      main.current.scrollTop = 0
    }
  }, [page])

  useEffect(() => {
    if (message === '') {
      return
    }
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
      } else if (event.key === 'Escape' && !searching && !isTyping(event.target)) {
        if (more) {
          setMore(false)
        } else if (selection !== null) {
          select(null)
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [more, searching, select, selection, toggleSidebar])

  const context = useMemo<ConsoleContextValue>(
    () => ({ viewer, data, refresh, selection, select, go, announce: setMessage }),
    [viewer, data, refresh, selection, select, go]
  )
  const signOutNow = (): void => void signOut()

  return (
    <ConsoleContext value={context}>
      <div className="sky" aria-hidden="true" />
      <div className="frame" data-sidebar={sidebar} data-details={selection !== null}>
        <Rail
          page={page}
          more={more}
          onArea={(area) => {
            if (area.key !== page.area) {
              go(area.path)
            } else if (!sidebar) {
              toggleSidebar()
            }
          }}
          onPage={go}
          onMore={() => setMore(!more)}
          onSignOut={signOutNow}
        />
        <SidebarPane page={page} console={context} open={sidebar} onFold={toggleSidebar} />
        <div className="middle pane">
          <TopBar
            page={page}
            sidebar={sidebar}
            onSidebar={toggleSidebar}
            onSearch={() => setSearching(true)}
          />
          <main id="main" ref={main} tabIndex={-1}>
            <div className="page" key={page.path}>
              <PageBody path={page.path} look={look} onLook={changeLook} onSignOut={signOutNow} />
            </div>
          </main>
        </div>
        <aside className="details" aria-label="Details" inert={selection === null}>
          {selection !== null && <DetailsPanel selection={selection} />}
        </aside>
        {more && <MoreSheet page={page} go={go} onClose={() => setMore(false)} onSignOut={signOutNow} />}
      </div>
      {searching && (
        <SearchPalette onClose={() => setSearching(false)} onToggleSidebar={toggleSidebar} />
      )}
      {!searching && <EntityPreview key={page.path} onOpen={select} />}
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
          team: metaContent('console-team'),
          operator: metaContent('console-operator') === 'true',
          csrfToken: metaContent('csrf-token')
        }}
      />
    </StrictMode>
  )
}
