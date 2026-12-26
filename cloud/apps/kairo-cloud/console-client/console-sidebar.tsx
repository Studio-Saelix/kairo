import type { ReactNode } from 'react'
import { hostLabel, hostState, type Bot, type ConsoleContextValue } from './console-data.js'
import { Glyph, Icon } from './console-icons.js'
import { AREA_LABELS, PAGES, type Page } from './console-routes.js'
import { MOD_KEY } from './console-text.js'
import { botWork, topLevelWork } from './work-data.js'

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
  const asking = topLevelWork(data).filter((entry) => entry.state === 'needs_you').length
  const botDetail = (bot: Bot): ReactNode => {
    const work = botWork(data, bot.machineId, bot.botId)
    if (work === null) {
      return bot.paused ? <small>Paused</small> : undefined
    }
    return work.word === 'Available' ? undefined : <small>{work.word}</small>
  }
  const details: Record<string, string> = {
    '/admin/board': asking > 0 ? `${asking} for you` : '',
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
              detail={botDetail(bot)}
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

export function SidebarPane({
  page,
  console,
  open,
  onFold
}: {
  page: Page
  console: ConsoleContextValue
  open: boolean
  onFold: () => void
}): ReactNode {
  const areaLabel = AREA_LABELS[page.area]
  return (
    <aside className="sidebar" aria-label={areaLabel} inert={!open}>
      <div className="sidebar-inner">
        <div className="sidebar-head">
          <strong>{areaLabel}</strong>
          <button
            type="button"
            className="icon-button"
            aria-label="Fold the sidebar"
            title={`Fold, ${MOD_KEY} B`}
            onClick={onFold}
          >
            <Icon name="sidebar" />
          </button>
        </div>
        <div className="sidebar-list">
          <Sidebar page={page} console={console} />
        </div>
      </div>
    </aside>
  )
}
