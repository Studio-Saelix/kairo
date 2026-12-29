import type { ReactNode } from 'react'
import { countedHosts, useConsole } from './console-data.js'
import { Glyph, Icon } from './console-icons.js'
import { areaLabel, hasProjects, type Page, type Target } from './console-routes.js'
import { BOXES } from './console-sidebar.js'
import { MOD_KEY } from './console-text.js'
import { useView } from './console-view.js'
import { Orb } from './pictures.js'
import { botName, botWork } from './work-data.js'

function crumbOf(page: Page, box: string, bot: string | undefined): string {
  if (page.path === '/admin/bot') {
    return bot ?? page.label
  }
  return page.area === 'inbox'
    ? (BOXES.find((entry) => entry.key === box)?.label ?? page.label)
    : page.label
}

export function TopBar({
  page,
  target,
  sidebar,
  side,
  onSidebar,
  onSearch,
  onChat
}: {
  page: Page
  target: Target | null
  sidebar: boolean
  side: boolean
  onSidebar: () => void
  onSearch: () => void
  onChat: () => void
}): ReactNode {
  const { data, go } = useConsole()
  const { project, box, chat } = useView()
  const hosts = countedHosts(data) ?? []
  const online = hosts.filter((host) => host.online).length
  const isAllHeard = !data.hosts.failed && online === hosts.length
  const isChatWorking = chat !== null && botWork(data, chat.machineId, chat.id)?.tone === 'working'
  return (
    <div className="top-bar">
      <button
        type="button"
        className="icon-button sidebar-opener"
        aria-label="Open the sidebar"
        aria-expanded={sidebar}
        title={`Sidebar, ${MOD_KEY} B`}
        onClick={onSidebar}
      >
        <Icon name="sidebar" />
      </button>
      <p className="crumb">
        {hasProjects(page) && project !== '' && (
          <>
            <button
              type="button"
              className="crumb-project"
              aria-label={`Project ${project}, change it`}
              onClick={() => {
                if (!sidebar) {
                  onSidebar()
                }
              }}
            >
              {project}
            </button>
            <Icon name="chevron" size={14} />
          </>
        )}
        <span>{areaLabel(page.area)}</span>
        <Icon name="chevron" size={14} />
        <strong>
          {crumbOf(
            page,
            box,
            target === null ? undefined : botName(data, target.machineId, target.id)
          )}
        </strong>
      </p>
      {hosts.length > 0 && (
        <button
          type="button"
          className={data.hosts.failed ? 'reach lost' : 'reach'}
          onClick={() => go('/admin/hosts')}
        >
          <Glyph tone={isAllHeard ? 'good' : 'away'} />
          <span>
            {data.hosts.failed
              ? 'Not connected'
              : isAllHeard
                ? 'Live'
                : `${online} of ${hosts.length} live`}
          </span>
        </button>
      )}
      <button
        type="button"
        className="icon-button search-opener"
        aria-label="Search"
        title={`Search, ${MOD_KEY} K`}
        onClick={onSearch}
      >
        <Icon name="search" />
      </button>
      <button
        type="button"
        className="icon-button chat-opener"
        aria-label="Open the chat"
        aria-expanded={side}
        title={`Chat, ${MOD_KEY} J`}
        onClick={onChat}
      >
        {!side && isChatWorking ? <Orb tone="working" size={20} /> : <Icon name="chat" />}
      </button>
    </div>
  )
}
