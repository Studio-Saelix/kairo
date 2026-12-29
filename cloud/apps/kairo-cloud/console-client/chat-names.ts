import { hostLabel, hostState, type ConsoleData } from './console-data.js'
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
  // A bare number says nothing about its repository, so it counts only where one pull request can be meant.
  const numbers = new Map<string, { rank: number; urls: Set<string> }>()
  const add = (name: string, entity: PreviewEntity): void => {
    if (!names.has(name)) {
      names.set(name, entity)
    }
  }
  for (const entry of work) {
    const at = { machineId: entry.machineId, id: entry.id }
    if (isTelling(entry.title)) {
      add(entry.title, { kind: 'work', ...at })
    }
    if (entry.issue !== undefined) {
      add(entry.issue.key, { kind: 'issue', ...at })
    }
    for (const { ref, url } of entry.pullRequests ?? []) {
      const entity = { kind: 'pull-request', ...at, url } as const
      add(ref, entity)
      add(url, entity)
      links.set(url, links.get(url) ?? entity)
      const number = /#(\d+)$/.exec(ref)?.[1]
      const known = number === undefined ? undefined : numbers.get(number)
      if (number !== undefined && known === undefined) {
        numbers.set(number, { rank: rank(entry), urls: new Set([url]) })
      } else if (known?.rank === rank(entry)) {
        known.urls.add(url)
      }
    }
  }
  for (const host of data.hosts.body?.hosts ?? []) {
    if (hostState(host) !== 'online') {
      add(hostLabel(host), { kind: 'host', machineId: host.machineId })
    }
  }
  const byNumber = (number: string | undefined): PreviewEntity | undefined => {
    const [url, other] = (number === undefined ? undefined : numbers.get(number)?.urls) ?? []
    return url === undefined || other !== undefined ? undefined : links.get(url)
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
