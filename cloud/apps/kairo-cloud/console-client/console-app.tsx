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
import { BoardPage, StatusPage } from './board-page.js'
import { BotPage, BotsPage } from './bots-page.js'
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
  type ConsoleData,
  type Selection,
  type Viewer
} from './console-data.js'
import { Glyph } from './console-icons.js'
import { useLook } from './console-look.js'
import { MoreSheet, Rail } from './console-rail.js'
import { targetPath, usePlace, type RAIL_AREAS, type Page, type Target } from './console-routes.js'
import { SidebarPane } from './console-sidebar.js'
import { formatClock } from './console-text.js'
import { ViewContext, useConsoleView } from './console-view.js'
import { EntityPreview } from './entity-preview.js'
import { InboxPage } from './inbox-page.js'
import { DeliveryPage, InsightsPage, LimitsPage, ProvidersPage } from './insights-pages.js'
import { ObjectivePage } from './objective-page.js'
import { OverviewPage, UpNextPage } from './overview-page.js'
import { PeoplePage } from './people-page.js'
import { SearchPalette } from './search-palette.js'
import { AccountPage, AlertsPage, AppearancePage, PageInsightPage } from './settings-pages.js'
import { SidePanel } from './side-panel.js'
import type { Look } from './sky-themes.js'
import { TopBar } from './top-bar.js'
import { findWork } from './work-data.js'
import { leadOf, topOf } from './work-story.js'
import './console.css'
import './console-pages.css'
import './console-side.css'
import './console-chat.css'
import './console-preview.css'

const SIDEBAR_KEY = 'kairo-cloud-sidebar'
const SIDE_KEY = 'kairo-cloud-side'
const PHONE_WIDTH = 860
const SIDEBAR_WIDTH = 1000
const SIDE_WIDTH = 1280

const isPhone = (): boolean => window.innerWidth <= PHONE_WIDTH

function PageBody({
  page,
  target,
  look,
  onLook,
  onSignOut
}: {
  page: Page
  target: Target | null
  look: Look
  onLook: (change: Partial<Look>) => void
  onSignOut: () => void
}): ReactNode {
  switch (page.path) {
    case '/admin/next':
      return <UpNextPage />
    case '/admin/inbox':
      return <InboxPage target={target} />
    case '/admin/board':
      return <BoardPage />
    case '/admin/status':
      return <StatusPage />
    case '/admin/work':
      return <ObjectivePage target={target} />
    case '/admin/bots':
      return <BotsPage />
    case '/admin/bot':
      return <BotPage target={target} />
    case '/admin/automations':
      return <AutomationsPage />
    case '/admin/insights':
      return <InsightsPage />
    case '/admin/usage':
      return <ProvidersPage />
    case '/admin/delivery':
      return <DeliveryPage />
    case '/admin/limits':
      return <LimitsPage />
    case '/admin/hosts':
      return <HostsPage />
    case '/admin/connectors':
      return <ConnectorsPage />
    case '/admin/deliveries':
      return <DeliveriesPage />
    case '/admin/artifacts':
      return <ArtifactsPage />
    case '/admin/people':
      return <PeoplePage />
    case '/admin/audit':
      return <AuditPage />
    case '/admin/account':
      return <AccountPage onSignOut={onSignOut} />
    case '/admin/appearance':
      return <AppearancePage look={look} onChange={onLook} />
    case '/admin/alerts':
      return <AlertsPage />
    case '/admin/page-insight':
      return <PageInsightPage />
    default:
      return <OverviewPage />
  }
}

/** A side of the frame: open or folded, as this browser last had it. A phone starts with both folded. */
function useFold(key: string, roomyWidth: number): [boolean, (open: boolean) => void] {
  const [isOpen, setOpen] = useState(() => {
    const stored = readStored(key)
    return !isPhone() && (typeof stored === 'boolean' ? stored : window.innerWidth >= roomyWidth)
  })
  const change = useCallback(
    (open: boolean) => {
      if (!isPhone()) {
        store(key, open)
      }
      setOpen(open)
    },
    [key]
  )
  return [isOpen, change]
}

/** The bot that has this work now, whose chat goes with its page. */
function botOf(data: ConsoleData, { machineId, id }: Target): Target | null {
  const entry = findWork(data, machineId, id)
  const botId =
    entry === undefined ? undefined : (leadOf(data, topOf(data, entry)).botId ?? entry.botId)
  return botId === undefined ? null : { machineId, id: botId }
}

// Escape closes a panel, but never with something half written in it.
const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLTextAreaElement ||
  (target instanceof HTMLInputElement && target.type === 'text')

/** Says so once when the page can't be read again, since everything on it is then older than it looks. */
function LostLine({ data, onRetry }: { data: ConsoleData; onRetry: () => void }): ReactNode {
  const { failed, readAt } = data.work
  return failed && readAt !== null ? (
    <p className="lost-line" role="status">
      <Glyph tone="away" />
      <span>This page lost its connection. Everything below is from {formatClock(readAt)}.</span>
      <button type="button" className="link" onClick={onRetry}>
        Connect again
      </button>
    </p>
  ) : null
}

function App({ viewer }: { viewer: Viewer }): ReactNode {
  const { page, target, address, go: openPath } = usePlace()
  const { data, refresh } = useConsoleData(viewer.operator)
  const view = useConsoleView()
  const [look, changeLook] = useLook()
  const [sidebar, setSidebar] = useFold(SIDEBAR_KEY, SIDEBAR_WIDTH)
  const [side, setSide] = useFold(SIDE_KEY, SIDE_WIDTH)
  const [selection, setSelection] = useState<Selection | null>(null)
  const [searching, setSearching] = useState(false)
  const [more, setMore] = useState(false)
  const [message, setMessage] = useState('')
  const main = useRef<HTMLElement>(null)
  const { setChat, setTalk, talk } = view

  const foldAll = useCallback(() => {
    setMore(false)
    if (isPhone()) {
      setSidebar(false)
      setSide(false)
    }
  }, [setSide, setSidebar])
  const go = useCallback(
    (path: string) => {
      setSelection(null)
      foldAll()
      openPath(path)
      main.current?.focus({ preventScroll: true })
    },
    [foldAll, openPath]
  )
  const openChat = useCallback(
    (bot: Target) => {
      foldAll()
      setSelection(null)
      setChat(bot)
      setTalk('bots')
      setSide(true)
    },
    [foldAll, setChat, setSide, setTalk]
  )
  const select = useCallback(
    (next: Selection | null) => {
      if (next?.kind === 'work') {
        const bot = botOf(data, next)
        if (bot !== null) {
          setChat(bot)
        }
        go(targetPath('/admin/work', next))
      } else if (next?.kind === 'bot') {
        const bot = { machineId: next.machineId, id: next.botId }
        setChat(bot)
        go(targetPath('/admin/bot', bot))
      } else {
        setSelection(next)
        if (next !== null) {
          foldAll()
          setSide(true)
        }
      }
    },
    [data, foldAll, go, setChat, setSide]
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
  }, [address])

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
      const key = event.key.toLowerCase()
      if (withMod && key === 'k') {
        event.preventDefault()
        setSearching(true)
      } else if (withMod && key === 'b') {
        event.preventDefault()
        setSidebar(!sidebar)
      } else if (withMod && (key === 'j' || key === 'i')) {
        event.preventDefault()
        const wanted = key === 'i' ? 'page' : talk
        const isShown = side && selection === null && talk === wanted
        setSelection(null)
        setTalk(wanted)
        setSide(!isShown)
      } else if (event.key === 'Escape' && !searching && !isTyping(event.target)) {
        if (selection !== null) {
          setSelection(null)
        } else {
          foldAll()
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [foldAll, searching, selection, setSide, setSidebar, setTalk, side, sidebar, talk])

  const context = useMemo<ConsoleContextValue>(
    () => ({ viewer, data, refresh, selection, select, openChat, go, announce: setMessage }),
    [viewer, data, refresh, selection, select, openChat, go]
  )
  // Until a chat is picked, the one beside a bot or its work is that bot's own.
  const pageBot = target === null ? null : page.path === '/admin/bot' ? target : botOf(data, target)
  const chat = view.chat ?? pageBot
  const signOutNow = (): void => void signOut()
  const openArea = (area: (typeof RAIL_AREAS)[number]): void => {
    if (area.key === page.area && !sidebar && !isPhone()) {
      setSidebar(true)
    }
    if (area.key === 'inbox') {
      view.setBox('all')
    }
    go(area.path)
  }

  return (
    <ConsoleContext value={context}>
      <ViewContext value={chat === view.chat ? view : { ...view, chat }}>
        <div className="sky" aria-hidden="true" />
        <div className="frame" data-sidebar={sidebar} data-side={side} data-more={more}>
          <Rail
            page={page}
            more={more}
            onArea={openArea}
            onMore={() => setMore(!more)}
            onSignOut={signOutNow}
          />
          <SidebarPane
            page={page}
            target={target}
            open={sidebar}
            side={side}
            onFold={() => setSidebar(false)}
          />
          <div className="middle pane">
            <TopBar
              page={page}
              target={target}
              sidebar={sidebar}
              side={side}
              onSidebar={() => setSidebar(true)}
              onSearch={() => setSearching(true)}
              onChat={() => {
                setSelection(null)
                setSide(true)
              }}
            />
            <LostLine data={data} onRetry={() => void refresh()} />
            <main id="main" ref={main} tabIndex={-1}>
              <div
                className="page"
                key={page.path + (page.isOfOne && target !== null ? target.id : '')}
              >
                <PageBody
                  page={page}
                  target={target}
                  look={look}
                  onLook={changeLook}
                  onSignOut={signOutNow}
                />
              </div>
            </main>
          </div>
          <SidePanel page={page} open={side} onFold={() => setSide(false)} />
          <button
            type="button"
            className="scrim"
            aria-label="Close"
            tabIndex={-1}
            onClick={foldAll}
          />
          {more && (
            <MoreSheet
              page={page}
              onArea={openArea}
              onClose={() => setMore(false)}
              onSignOut={signOutNow}
            />
          )}
        </div>
        {searching && (
          <SearchPalette
            onClose={() => setSearching(false)}
            onSidebar={() => setSidebar(!sidebar)}
          />
        )}
        {!searching && <EntityPreview key={address} onOpen={select} />}
        <p className={message === '' ? 'visually-hidden' : 'toast'} role="status">
          {message}
        </p>
      </ViewContext>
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
