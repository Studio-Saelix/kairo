import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { hostAbout } from './cloud-pages.js'
import { artifactLabel, hostLabel, machineLabel, useConsole } from './console-data.js'
import { Icon, type IconName } from './console-icons.js'
import { PAGES } from './console-routes.js'
import { agentName, formatUntil } from './console-text.js'
import { ownerLabel, topLevelWork, workState } from './work-data.js'

type Entry = Readonly<{
  key: string
  label: string
  about: string
  group: string
  icon: IconName
  run: () => void
}>

const MAX_RESULTS = 30

function score(entry: Entry, words: readonly string[]): number {
  const label = entry.label.toLowerCase()
  const about = entry.about.toLowerCase()
  let total = 0
  for (const word of words) {
    if (label.startsWith(word)) {
      total += 4
    } else if (label.includes(word)) {
      total += 2
    } else if (about.includes(word)) {
      total += 1
    } else {
      return 0
    }
  }
  return total
}

export function SearchPalette({
  onClose,
  onToggleSidebar
}: {
  onClose: () => void
  onToggleSidebar: () => void
}): ReactNode {
  const { data, go, select } = useConsole()
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const dialog = useRef<HTMLDialogElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const id = useId()

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])

  const entries = useMemo<Entry[]>(() => {
    const open = (path: string, then?: () => void) => () => {
      go(path)
      then?.()
    }
    return [
      ...PAGES.map((page) => ({
        key: page.path,
        label: page.title,
        about: page.group ?? '',
        group: 'Pages',
        icon: page.icon,
        run: open(page.path)
      })),
      ...topLevelWork(data).map((entry) => ({
        key: `work/${entry.machineId}/${entry.id}`,
        label: entry.title,
        about: `${workState(data, entry).word}, ${ownerLabel(data, entry)}`,
        group: 'Work',
        icon: 'work' as const,
        run: open('/admin/board', () =>
          select({ kind: 'work', machineId: entry.machineId, id: entry.id })
        )
      })),
      ...(data.hosts.body?.hosts ?? []).map((host) => ({
        key: `host/${host.machineId}`,
        label: hostLabel(host),
        about: hostAbout(host),
        group: 'Hosts',
        icon: 'hosts' as const,
        run: open('/admin/hosts', () => select({ kind: 'host', machineId: host.machineId }))
      })),
      ...(data.bots.body?.bots ?? []).map((bot) => ({
        key: `bot/${bot.machineId}/${bot.botId}`,
        label: bot.name,
        about: `${agentName(bot.agent)} on ${machineLabel(data, bot.machineId)}`,
        group: 'Bots',
        icon: 'bots' as const,
        run: open('/admin/hosts', () =>
          select({ kind: 'bot', machineId: bot.machineId, botId: bot.botId })
        )
      })),
      ...(data.artifacts.body?.artifacts ?? []).map((artifact) => ({
        key: `artifact/${artifact.slug}`,
        label: artifactLabel(artifact),
        about: `Expires ${formatUntil(artifact.expiresAt).toLowerCase()}`,
        group: 'Artifacts',
        icon: 'artifacts' as const,
        run: open('/admin/artifacts', () => select({ kind: 'artifact', slug: artifact.slug }))
      })),
      {
        key: 'sidebar',
        label: 'Fold or open the sidebar',
        about: '',
        group: 'View',
        icon: 'sidebar' as const,
        run: onToggleSidebar
      }
    ]
  }, [data, go, onToggleSidebar, select])

  const results = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    if (words.length === 0) {
      return entries.slice(0, MAX_RESULTS)
    }
    return entries
      .map((entry) => ({ entry, score: score(entry, words) }))
      .filter((result) => result.score > 0)
      .toSorted((a, b) => b.score - a.score)
      .slice(0, MAX_RESULTS)
      .map((result) => result.entry)
  }, [entries, query])
  const current = Math.min(active, results.length - 1)

  useEffect(() => {
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [current, results])

  const choose = (entry: Entry | undefined): void => {
    if (entry === undefined) {
      return
    }
    onClose()
    entry.run()
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      if (results.length > 0) {
        setActive((current + step + results.length) % results.length)
      }
    } else if (event.key === 'Enter') {
      event.preventDefault()
      choose(results[current])
    }
  }

  return (
    <dialog
      ref={dialog}
      className="palette"
      aria-label="Search"
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose()
        }
      }}
    >
      <div className="palette-inner">
        <label className="palette-field">
          <Icon name="search" />
          <input
            autoFocus
            type="text"
            role="combobox"
            aria-label="Search pages, hosts, bots and artifacts"
            aria-expanded="true"
            aria-controls={id}
            aria-activedescendant={results.length > 0 ? `${id}-${current}` : undefined}
            autoComplete="off"
            spellCheck={false}
            placeholder="Find a page, host, bot or artifact"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setActive(0)
            }}
            onKeyDown={onKeyDown}
          />
          <button type="button" className="icon-button" aria-label="Close search" onClick={onClose}>
            <Icon name="close" />
          </button>
        </label>
        <ul ref={list} id={id} role="listbox" aria-label="Results">
          {results.map((entry, index) => (
            <li
              key={entry.key}
              id={`${id}-${index}`}
              role="option"
              aria-selected={index === current}
              onPointerMove={() => setActive(index)}
              onClick={() => choose(entry)}
            >
              <Icon name={entry.icon} size={16} />
              <span>{entry.label}</span>
              <small>{entry.about}</small>
              <small className="palette-group">{entry.group}</small>
            </li>
          ))}
        </ul>
        {results.length === 0 && <p className="empty">Nothing here is called “{query}”.</p>}
      </div>
    </dialog>
  )
}
