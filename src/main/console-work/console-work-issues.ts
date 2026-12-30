// The issues this computer works on, read again now and then from the tool each one lives in, so the
// console can say how it stands (ADR-0012). Reports never wait for a read.
import { BoundedMap } from '../../shared/collections/bounded-map'
import type { TaskProvider } from '../../shared/work-items/task-providers'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import {
  WORK_ISSUE_STATES,
  WORK_LIMITS,
  type WorkIssue,
  type WorkTool
} from '../../../cloud/packages/connector-contract/src/work-messages'

export const CONSOLE_TOOLS = {
  github: { id: 'github', name: 'GitHub' },
  gitlab: { id: 'gitlab', name: 'GitLab' },
  linear: { id: 'linear', name: 'Linear' },
  jira: { id: 'jira', name: 'Jira' },
  miotsu: { id: 'miotsu', name: 'Miotsu' }
} as const satisfies Record<TaskProvider, WorkTool>

const OPEN_EVERY_MS = 5 * 60_000
const CLOSED_EVERY_MS = 6 * 60 * 60_000
// Its issue can still move just after the work ends.
const SETTLED_AFTER_MS = 60 * 60_000
const ISSUES_MAX = 1_000

export type ConsoleIssueLink = {
  /** Always the same for the same issue, and never for two. */
  id: string
  /** Asks its tool how it stands. Null when that didn't work. */
  read: () => Promise<WorkIssue | null>
}

export type ConsoleIssueFacts = {
  key: string
  title?: string | undefined
  url?: string | null | undefined
  project?: string | undefined
  /** By the name its tool gives it. A type the contract doesn't know is left out. */
  state?: { name: string; type?: string | undefined } | undefined
}

type Kept = { triedAt: number; facts: WorkIssue | null }

export class ConsoleIssues {
  private readonly kept = new BoundedMap<string, Kept>({ maxEntries: ISSUES_MAX })
  private readonly due = new Map<string, ConsoleIssueLink>()
  private reading: Promise<void> | null = null

  constructor(
    /** An issue reads differently than before. */
    private readonly changed: () => void,
    private readonly now: () => number = Date.now,
    /** Anything read before then is old. */
    private readonly staleBefore: () => number = () => 0
  ) {}

  /** What the last read said, asking for a newer one when it is due. */
  read(link: ConsoleIssueLink, closedAt: number | null): WorkIssue | null {
    const kept = this.kept.get(link.id)
    const now = this.now()
    const isSettled = closedAt !== null && now - closedAt > SETTLED_AFTER_MS
    const every = isSettled ? CLOSED_EVERY_MS : OPEN_EVERY_MS
    if (!kept || now - kept.triedAt >= every || kept.triedAt < this.staleBefore()) {
      this.due.set(link.id, link)
      this.reading ??= this.readDue().finally(() => {
        this.reading = null
      })
    }
    return kept?.facts ?? null
  }

  /** Resolves once every read asked for so far has ended. */
  async settled(): Promise<void> {
    await this.reading
  }

  private async readDue(): Promise<void> {
    let isChanged = false
    for (const [id, link] of this.due) {
      this.due.delete(id)
      const before = this.kept.get(id)?.facts ?? null
      const readAt = this.now()
      this.kept.set(id, { triedAt: readAt, facts: before })
      const read = await link.read().catch(() => null)
      if (read) {
        // What this read didn't get keeps its older value, which carries its own time.
        const facts = { ...before, ...read, ...(read.state ? { readAt } : {}) }
        this.kept.set(id, { triedAt: readAt, facts })
        isChanged ||= !isSame(facts, before)
      }
    }
    if (isChanged) {
      this.changed()
    }
  }
}

/** The one shape every tool's issue takes. Nothing else of it leaves this computer. */
export function consoleIssue(tool: WorkTool, issue: ConsoleIssueFacts): WorkIssue {
  const title = oneLine(issue.title ?? '')
  const project = oneLine(issue.project ?? '')
  const name = oneLine(issue.state?.name ?? '')
  const type = WORK_ISSUE_STATES.find((known) => known === issue.state?.type)
  return {
    key: oneLine(issue.key),
    tool,
    ...(title ? { title } : {}),
    ...(issue.url ? { url: issue.url } : {}),
    ...(project ? { project } : {}),
    ...(name ? { state: { name, ...(type ? { type } : {}) } } : {})
  }
}

function oneLine(text: string): string {
  return sliceAtCodeUnitLimit(text.replace(/\s+/g, ' ').trim(), WORK_LIMITS.title)
}

function isSame(a: WorkIssue, b: WorkIssue | null): boolean {
  return JSON.stringify({ ...a, readAt: 0 }) === JSON.stringify({ ...b, readAt: 0 })
}
