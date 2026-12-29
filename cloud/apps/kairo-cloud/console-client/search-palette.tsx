import {
  Fragment,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode
} from 'react'
import { automationsOf, startsOn } from './automation-data.js'
import { hostAbout } from './cloud-parts.js'
import {
  artifactLabel,
  hostLabel,
  useConsole,
  type ConsoleData,
  type Selection,
  type WorkEntry
} from './console-data.js'
import { Icon, type IconName } from './console-icons.js'
import { PAGES, areaLabel, targetPath } from './console-routes.js'
import { MOD_KEY, formatUntil } from './console-text.js'
import { useView } from './console-view.js'
import { botsOf, openWorkOf, ownerLabel, workState } from './work-data.js'
import { questionTitle } from './question-answers.js'
import { leadOf, openWork, projectOf, projectsOf, questionsOf } from './work-story.js'

type Entry = Readonly<{
  key: string
  label: string
  about: string
  group: string
  icon: IconName
  hint?: string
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

/** The step it is at, or how it stands where it has no steps. */
function aboutWork(data: ConsoleData, entry: WorkEntry): string {
  const lead = leadOf(data, entry)
  return lead === entry ? workState(data, entry).word : lead.title
}

export function SearchPalette({
  onClose,
  onSidebar
}: {
  onClose: () => void
  onSidebar: () => void
}): ReactNode {
  const { data, go, select, openChat } = useConsole()
  const { setProject, isSnoozed } = useView()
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
    const beside = (path: string, selection: Selection) => () => {
      go(path)
      select(selection)
    }
    return [
      ...questionsOf(data)
        .filter((entry) => !isSnoozed(`${entry.machineId}/${entry.id}`))
        .map((entry) => ({
          key: `question/${entry.machineId}/${entry.id}`,
          label: questionTitle(entry),
          about: projectOf(data, entry) ?? ownerLabel(data, entry),
          group: 'Needs you',
          icon: 'inbox' as const,
          run: () => go(targetPath('/admin/inbox', { machineId: entry.machineId, id: entry.id }))
        })),
      ...openWork(data, '').map((entry) => ({
        key: `work/${entry.machineId}/${entry.id}`,
        label: entry.title,
        about: [projectOf(data, entry), aboutWork(data, entry)].filter(Boolean).join(', '),
        group: 'Objectives',
        icon: 'board' as const,
        run: () => select({ kind: 'work', machineId: entry.machineId, id: entry.id })
      })),
      ...botsOf(data).map(({ machineId, id, name, word }) => ({
        key: `bot/${machineId}/${id}`,
        label: `Message ${name}`,
        about: openWorkOf(data, machineId, id)[0]?.title ?? word,
        group: 'Bots',
        icon: 'chat' as const,
        run: () => openChat({ machineId, id })
      })),
      ...projectsOf(data).map((name) => ({
        key: `project/${name}`,
        label: `Show only ${name}`,
        about: '',
        group: 'Projects',
        icon: 'goal' as const,
        run: () => setProject(name)
      })),
      ...PAGES.filter((page) => !page.isOfOne).map((page) => ({
        key: page.path,
        label: page.title,
        about: areaLabel(page.area),
        group: 'Pages',
        icon: page.icon,
        run: () => go(page.path)
      })),
      {
        key: 'sidebar',
        label: 'Fold or open the sidebar',
        about: '',
        group: 'View',
        icon: 'sidebar' as const,
        hint: `${MOD_KEY} B`,
        run: onSidebar
      },
      ...automationsOf(data).map((entry) => ({
        key: `automation/${entry.machineId}/${entry.id}`,
        label: entry.title,
        about: startsOn(data, entry),
        group: 'Automations',
        icon: 'automations' as const,
        run: beside('/admin/automations', {
          kind: 'automation',
          machineId: entry.machineId,
          id: entry.id
        })
      })),
      ...(data.hosts.body?.hosts ?? []).map((host) => ({
        key: `host/${host.machineId}`,
        label: hostLabel(host),
        about: hostAbout(host),
        group: 'Hosts',
        icon: 'hosts' as const,
        run: beside('/admin/hosts', { kind: 'host', machineId: host.machineId })
      })),
      ...(data.artifacts.body?.artifacts ?? []).map((artifact) => ({
        key: `artifact/${artifact.slug}`,
        label: artifactLabel(artifact),
        about: `Expires ${formatUntil(artifact.expiresAt).toLowerCase()}`,
        group: 'Artifacts',
        icon: 'artifacts' as const,
        run: beside('/admin/artifacts', { kind: 'artifact', slug: artifact.slug })
      }))
    ]
  }, [data, go, isSnoozed, onSidebar, openChat, select, setProject])

  // Groups keep together, the one with the best match first.
  const results = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    if (words.length === 0) {
      return entries
    }
    const found = entries
      .map((entry) => ({ entry, score: score(entry, words) }))
      .filter((result) => result.score > 0)
      .toSorted((a, b) => b.score - a.score)
      .slice(0, MAX_RESULTS)
      .map((result) => result.entry)
    const groups = [...new Set(found.map((entry) => entry.group))]
    return groups.flatMap((group) => found.filter((entry) => entry.group === group))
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
      aria-label="Find or message a bot"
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
            aria-label="Find or message a bot"
            aria-expanded="true"
            aria-controls={id}
            aria-activedescendant={results.length > 0 ? `${id}-${current}` : undefined}
            autoComplete="off"
            spellCheck={false}
            placeholder="Find an objective, page or event, or message a bot"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setActive(0)
            }}
            onKeyDown={onKeyDown}
          />
          <button type="button" className="palette-close" aria-label="Close" onClick={onClose}>
            <span>Esc</span>
            <Icon name="close" size={16} />
          </button>
          <kbd aria-hidden="true">{MOD_KEY} K</kbd>
        </label>
        <ul ref={list} id={id} role="listbox" aria-label="Results">
          {results.map((entry, index) => (
            <Fragment key={entry.key}>
              {entry.group !== results[index - 1]?.group && (
                <li role="presentation" className="palette-group">
                  {entry.group}
                </li>
              )}
              <li
                id={`${id}-${index}`}
                role="option"
                aria-selected={index === current}
                onPointerMove={() => setActive(index)}
                onClick={() => choose(entry)}
              >
                <Icon name={entry.icon} size={16} />
                <span>{entry.label}</span>
                <small>{entry.about}</small>
                {entry.hint !== undefined && <kbd aria-hidden="true">{entry.hint}</kbd>}
              </li>
            </Fragment>
          ))}
        </ul>
        {results.length === 0 && <p className="empty">Nothing here is called “{query}”.</p>}
      </div>
    </dialog>
  )
}
