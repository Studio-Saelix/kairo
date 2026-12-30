import type { ReactNode } from 'react'
import { automationKind, automationsOf } from './automation-data.js'
import { countedHosts, hostLabel, hostState, useConsole, type WorkEntry } from './console-data.js'
import { Glyph, Icon, type IconName } from './console-icons.js'
import {
  PAGES,
  areaLabel,
  hasProjects,
  isTarget,
  type Page,
  type Target
} from './console-routes.js'
import { MOD_KEY } from './console-text.js'
import { useView, type AutomationKind, type InboxBox } from './console-view.js'
import { updatesOf } from './inbox-updates.js'
import { Monogram } from './pictures.js'
import { botsOf } from './work-data.js'
import { isIn, leadState, openWork, projectOf, projectsOf, questionsOf } from './work-story.js'

export const BOXES: readonly { key: InboxBox; label: string; icon: IconName }[] = [
  { key: 'all', label: 'Everything', icon: 'inbox' },
  { key: 'decisions', label: 'Decisions', icon: 'goal' },
  { key: 'updates', label: 'Updates', icon: 'list' },
  { key: 'snoozed', label: 'Snoozed', icon: 'snooze' }
]
const KINDS: readonly { key: AutomationKind; label: string; icon: IconName }[] = [
  { key: 'all', label: 'All', icon: 'list' },
  { key: 'schedule', label: 'Schedules', icon: 'automations' },
  { key: 'wait', label: 'Waits', icon: 'wait' },
  { key: 'event', label: 'Events', icon: 'event' },
  { key: 'webhook', label: 'Webhooks', icon: 'hook' }
]
const OVERVIEW_BOTS = 9
const PROJECT_WORK = 4
const ONE_PROJECT_WORK = 12

function SideItem({
  icon,
  label,
  end,
  isUrgent = false,
  kind = '',
  current,
  onOpen
}: {
  icon?: ReactNode
  label: string
  end?: ReactNode
  isUrgent?: boolean
  kind?: string
  current: boolean
  onOpen: () => void
}): ReactNode {
  return (
    <button
      type="button"
      className={`side-item ${kind}`.trim()}
      aria-current={current ? 'true' : undefined}
      onClick={onOpen}
    >
      {icon}
      <span>{label}</span>
      {end !== undefined && end !== 0 && <b className={isUrgent ? 'needs' : undefined}>{end}</b>}
    </button>
  )
}

function PageItems({
  page,
  group,
  ends
}: {
  page: Page
  group?: string
  ends?: Readonly<Record<string, ReactNode>>
}): ReactNode {
  const { go } = useConsole()
  return PAGES.filter(
    (entry) => entry.area === page.area && entry.group === group && !entry.isOfOne
  ).map((entry) => (
    <SideItem
      key={entry.path}
      icon={<Icon name={entry.icon} size={16} />}
      label={entry.label}
      end={ends?.[entry.path]}
      current={entry.path === page.path}
      onOpen={() => go(entry.path)}
    />
  ))
}

function BotItems({
  most,
  isCurrent,
  onOpen
}: {
  most?: number
  isCurrent: (bot: Target) => boolean
  onOpen: (bot: Target) => void
}): ReactNode {
  const { data, go } = useConsole()
  const bots = botsOf(data)
  return (
    <>
      {bots.slice(0, most).map(({ machineId, id, name, tone, word }) => (
        <button
          key={`${machineId}/${id}`}
          type="button"
          className="side-item of-bot"
          aria-current={isCurrent({ machineId, id }) ? 'true' : undefined}
          onClick={() => onOpen({ machineId, id })}
        >
          <Monogram name={name} tone={tone} />
          <span>{name}</span>
          <span className="visually-hidden">, {word}</span>
        </button>
      ))}
      {most !== undefined && bots.length > most && (
        <SideItem
          icon={<Icon name="more" size={16} />}
          label={`All ${bots.length} bots`}
          current={false}
          onOpen={() => go('/admin/bots')}
        />
      )}
    </>
  )
}

/** Rooms are chats, and chats come to this page with a later step. */
function Rooms(): ReactNode {
  return (
    <>
      <h3>Rooms</h3>
      <p className="side-note">Only in Kairo for now</p>
    </>
  )
}

function InboxItems({ page }: { page: Page }): ReactNode {
  const { data, go } = useConsole()
  const { project, box, setBox, boxHost, setBoxHost, isRead, isSnoozed } = useView()
  const asking = questionsOf(data, project)
  const snoozed = asking.filter((entry) => isSnoozed(`${entry.machineId}/${entry.id}`)).length
  const unread = updatesOf(data, project).filter((update) => !isRead(update.key, update.at)).length
  const ends = { all: undefined, decisions: asking.length - snoozed, updates: unread, snoozed }
  const hosts = countedHosts(data) ?? []
  return (
    <>
      {BOXES.map(({ key, label, icon }) => (
        <SideItem
          key={key}
          icon={<Icon name={icon} size={16} />}
          label={label}
          end={ends?.[key]}
          isUrgent={key === 'decisions'}
          current={box === key}
          onOpen={() => {
            setBox(key)
            go(page.path)
          }}
        />
      ))}
      <h3>Hosts</h3>
      <SideItem
        icon={<Icon name="hosts" size={16} />}
        label="All hosts"
        current={boxHost === ''}
        onOpen={() => {
          setBoxHost('')
          go(page.path)
        }}
      />
      {hosts.map((host) => (
        <SideItem
          key={host.machineId}
          icon={<Glyph tone={host.online ? 'good' : 'away'} />}
          label={hostLabel(host)}
          current={boxHost === host.machineId}
          onOpen={() => {
            setBoxHost(host.machineId)
            go(page.path)
          }}
        />
      ))}
    </>
  )
}

function BoardItems({ page, target }: { page: Page; target: Target | null }): ReactNode {
  const { data, select, go } = useConsole()
  const { project, setProject } = useView()
  const projects = project === '' ? projectsOf(data) : [project]
  const most = project === '' ? PROJECT_WORK : ONE_PROJECT_WORK
  const work = openWork(data, project)
  const without = work.filter((entry) => projectOf(data, entry) === undefined)
  const group = (label: string, entries: readonly WorkEntry[], onMore?: () => void): ReactNode =>
    entries.length > 0 && (
      <div key={label}>
        <h3>{label}</h3>
        {entries.slice(0, most).map((entry) => (
          <SideItem
            key={`${entry.machineId}/${entry.id}`}
            icon={<Glyph tone={leadState(data, entry).tone} />}
            label={entry.title}
            current={page.path === '/admin/work' && isTarget(target, entry.machineId, entry.id)}
            onOpen={() => select({ kind: 'work', machineId: entry.machineId, id: entry.id })}
          />
        ))}
        {entries.length > most && (
          <SideItem
            label={`${entries.length - most} more`}
            kind="of-more"
            current={false}
            onOpen={() => {
              onMore?.()
              go('/admin/board')
            }}
          />
        )}
      </div>
    )
  return (
    <>
      <PageItems page={page} />
      {projects.map((name) =>
        group(
          project === '' ? name : 'Objectives',
          work.filter((entry) => isIn(data, name, entry)),
          () => setProject(name)
        )
      )}
      {project === '' && group('No project', without)}
    </>
  )
}

function AutomationItems(): ReactNode {
  const { data, go } = useConsole()
  const { project, automationKind: current, setAutomationKind } = useView()
  const automations = automationsOf(data, project)
  return KINDS.map(({ key, label, icon }) => (
    <SideItem
      key={key}
      icon={<Icon name={icon} size={16} />}
      label={label}
      end={
        key === 'all'
          ? automations.length
          : automations.filter((entry) => automationKind(entry) === key).length
      }
      current={current === key}
      onOpen={() => {
        setAutomationKind(key)
        go('/admin/automations')
      }}
    />
  ))
}

function CloudItems({ page }: { page: Page }): ReactNode {
  const { data } = useConsole()
  const away = (countedHosts(data) ?? []).filter((host) => hostState(host) === 'offline').length
  const waiting =
    data.deliveries.body?.machines.reduce((sum, machine) => sum + machine.openCount, 0) ?? 0
  const ends = {
    '/admin/hosts': away > 0 ? `${away} away` : undefined,
    '/admin/deliveries': waiting
  }
  return ['Reach', 'Shared', 'Safety'].map((group) => (
    <div key={group}>
      <h3>{group}</h3>
      <PageItems page={page} group={group} ends={ends} />
    </div>
  ))
}

function AreaItems({
  page,
  target,
  side
}: {
  page: Page
  target: Target | null
  side: boolean
}): ReactNode {
  const { data, select, openChat } = useConsole()
  const { talk, chat } = useView()
  switch (page.area) {
    case 'overview':
      return (
        <>
          <PageItems page={page} />
          <h3>Bots</h3>
          <BotItems
            most={OVERVIEW_BOTS}
            isCurrent={(bot) => side && talk === 'bots' && isTarget(chat, bot.machineId, bot.id)}
            onOpen={openChat}
          />
          <Rooms />
        </>
      )
    case 'inbox':
      return <InboxItems page={page} />
    case 'board':
      return <BoardItems page={page} target={target} />
    case 'bots':
      return (
        <>
          <PageItems page={page} ends={{ '/admin/bots': botsOf(data).length }} />
          <BotItems
            isCurrent={(bot) =>
              page.path === '/admin/bot' && isTarget(target, bot.machineId, bot.id)
            }
            onOpen={({ machineId, id }) => select({ kind: 'bot', machineId, botId: id })}
          />
          <Rooms />
        </>
      )
    case 'automations':
      return <AutomationItems />
    case 'cloud':
      return <CloudItems page={page} />
    default:
      return <PageItems page={page} />
  }
}

function ProjectPicker({ page, target }: { page: Page; target: Target | null }): ReactNode {
  const { data, go } = useConsole()
  const { project, setProject } = useView()
  const asking = questionsOf(data)
  return (
    <label className="project-picker" title="Show one project or all of them">
      <span className="visually-hidden">Project</span>
      <select
        value={project}
        onChange={(event) => {
          setProject(event.target.value)
          if (page.path === '/admin/work' && target !== null) {
            go('/admin/board')
          }
        }}
      >
        <option value="">All projects</option>
        {projectsOf(data).map((name) => {
          const waiting = asking.filter((entry) => projectOf(data, entry) === name).length
          return (
            <option key={name} value={name}>
              {name}
              {waiting > 0 && ` (${waiting})`}
            </option>
          )
        })}
      </select>
      <Icon name="chevron" size={14} />
    </label>
  )
}

export function SidebarPane({
  page,
  target,
  open,
  side,
  onFold
}: {
  page: Page
  target: Target | null
  open: boolean
  side: boolean
  onFold: () => void
}): ReactNode {
  const { data, go } = useConsole()
  const { project, setProject } = useView()
  const isScoped = hasProjects(page)
  const elsewhere =
    project === '' ? 0 : questionsOf(data).length - questionsOf(data, project).length
  return (
    <aside className="sidebar" aria-label={areaLabel(page.area)} inert={!open}>
      <div className="sidebar-inner">
        <div className="sidebar-head">
          {isScoped ? (
            <ProjectPicker page={page} target={target} />
          ) : (
            <strong>{areaLabel(page.area)}</strong>
          )}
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
          {isScoped && elsewhere > 0 && (
            <button
              type="button"
              className="side-item elsewhere"
              onClick={() => {
                setProject('')
                go('/admin/inbox')
              }}
            >
              <Glyph tone="warn" size={13} />
              <span>{elsewhere} for you in other projects</span>
            </button>
          )}
          <AreaItems page={page} target={target} side={side} />
        </div>
      </div>
    </aside>
  )
}
