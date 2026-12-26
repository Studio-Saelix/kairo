import type { ReactNode } from 'react'
import { hostState, useConsole } from './console-data.js'
import { Glyph, Icon } from './console-icons.js'
import { AREA_LABELS, type Page } from './console-routes.js'
import { MOD_KEY } from './console-text.js'

export function TopBar({
  page,
  sidebar,
  onSidebar,
  onSearch
}: {
  page: Page
  sidebar: boolean
  onSidebar: () => void
  onSearch: () => void
}): ReactNode {
  const { data, go } = useConsole()
  const hosts = data.hosts.body?.hosts.filter((host) => hostState(host) !== 'revoked') ?? []
  const online = hosts.filter((host) => host.online).length
  return (
    <div className="top-bar">
      {!sidebar && (
        <button
          type="button"
          className="icon-button sidebar-opener"
          aria-label="Open the sidebar"
          title={`Sidebar, ${MOD_KEY} B`}
          onClick={onSidebar}
        >
          <Icon name="sidebar" />
        </button>
      )}
      <p className="crumb">
        <span>{AREA_LABELS[page.area]}</span>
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
        title={`Search, ${MOD_KEY} K`}
        onClick={onSearch}
      >
        <Icon name="search" />
      </button>
    </div>
  )
}
