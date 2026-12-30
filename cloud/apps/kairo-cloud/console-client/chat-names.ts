import { hostLabel, hostState, type ConsoleData, type WorkEntry } from './console-data.js'
import type { Target } from './console-routes.js'
import type { PreviewEntity } from './entity-mention.js'
import { isWork } from './work-data.js'

/** Text as it stands, or a name in it that has a preview. */
export type NamedPart = string | Readonly<{ name: string; entity: PreviewEntity }>
export type NameFinder = Readonly<{
  /** Marks a name the first time a passage has it. */
  inText: (text: string) => readonly NamedPart[]
  atLink: (url: string) => PreviewEntity | undefined
}>

const NUMBERED = '(?:[Pp]ull request |PR )?#(\\d+)|(?:[Pp]ull request|PR) (\\d+)'
const escaped = (name: string): string => name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
// A title of one word is too likely to be only that word.
const isTelling = (title: string): boolean => /\S\s+\S/.test(title)

/** Finds the work, issues, pull requests and unreachable hosts a bot's chat names. */
export function chatNames(data: ConsoleData, bot: Target): NameFinder {
  const rank = ({ machineId, botId }: { machineId: string; botId?: string }): number =>
    machineId !== bot.machineId ? 2 : botId === bot.id ? 0 : 1
  const work = (data.work.body?.records ?? []).filter(isWork).toSorted((a, b) => rank(a) - rank(b))
  const names = new Map<string, PreviewEntity>()
  const links = new Map<string, PreviewEntity>()
  // A bare number says nothing about its repository, so it counts only where one thing can be meant.
  const numbers = new Map<string, { rank: number; meant: Map<string, PreviewEntity> }>()
  const add = (name: string, entity: PreviewEntity): void => {
    if (!names.has(name)) {
      names.set(name, entity)
    }
  }
  const addNumber = (ref: string, entry: WorkEntry, entity: PreviewEntity): void => {
    const number = /#(\d+)$/.exec(ref)?.[1]
    if (number === undefined) {
      return
    }
    const known = numbers.get(number)
    if (known === undefined) {
      numbers.set(number, { rank: rank(entry), meant: new Map([[ref, entity]]) })
    } else if (known.rank === rank(entry) && !known.meant.has(ref)) {
      known.meant.set(ref, entity)
    }
  }
  for (const entry of work) {
    const at = { machineId: entry.machineId, id: entry.id }
    if (isTelling(entry.title)) {
      add(entry.title, { kind: 'work', ...at })
    }
    if (entry.issue !== undefined) {
      const entity = { kind: 'issue', ...at } as const
      add(entry.issue.key, entity)
      addNumber(entry.issue.key, entry, entity)
    }
    for (const { ref, url } of entry.pullRequests ?? []) {
      const entity = { kind: 'pull-request', ...at, url } as const
      add(ref, entity)
      add(url, entity)
      links.set(url, links.get(url) ?? entity)
      addNumber(ref, entry, entity)
    }
  }
  for (const host of data.hosts.body?.hosts ?? []) {
    if (hostState(host) !== 'online') {
      add(hostLabel(host), { kind: 'host', machineId: host.machineId })
    }
  }
  const byNumber = (number: string | undefined): PreviewEntity | undefined => {
    const [one, other] =
      (number === undefined ? undefined : numbers.get(number)?.meant.values()) ?? []
    return other === undefined ? one : undefined
  }
  // Longer names first, so a title wins over a shorter one inside it.
  const known = [...names.keys()].toSorted((a, b) => b.length - a.length).map(escaped)
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}/_-])(?:${[...known, NUMBERED].join('|')})(?![\\p{L}\\p{N}_-]|[./]\\p{N}|/)`,
    'gu'
  )
  return {
    atLink: (url) => links.get(url),
    inText: (text) => {
      const parts: NamedPart[] = []
      const seen = new Set<string>()
      let end = 0
      for (const match of text.matchAll(pattern)) {
        const [name] = match
        const entity = names.get(name) ?? byNumber(match[1] ?? match[2])
        const key = JSON.stringify(entity)
        if (entity !== undefined && !seen.has(key)) {
          seen.add(key)
          parts.push(text.slice(end, match.index), { name, entity })
          end = match.index + name.length
        }
      }
      parts.push(text.slice(end))
      return parts.filter((part) => part !== '')
    }
  }
}
