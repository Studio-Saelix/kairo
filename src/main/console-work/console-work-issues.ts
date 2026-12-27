// The Miotsu issues this computer works on, read again now and then through its own connection, so the
// console can say how each one stands (ADR-0012). Reports never wait for a read.
import { BoundedMap } from '../../shared/collections/bounded-map'
import type {
  MiotsuIssue,
  MiotsuIssueGetResult,
  MiotsuProjectGetResult,
  MiotsuProjectState
} from '../../shared/miotsu/miotsu-issue-types'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import {
  WORK_ISSUE_STATES,
  WORK_LIMITS,
  type WorkIssue
} from '../../../cloud/packages/connector-contract/src/work-messages'

const OPEN_EVERY_MS = 5 * 60_000
const CLOSED_EVERY_MS = 6 * 60 * 60_000
// Its issue can still move just after the work ends.
const SETTLED_AFTER_MS = 60 * 60_000
const PROJECT_EVERY_MS = 60 * 60_000
const ISSUES_MAX = 1_000

export type ConsoleIssueRef = Readonly<{
  installationId: string
  apiOrigin: string
  account?: string
  issue: string
}>
type Connection = Omit<ConsoleIssueRef, 'issue'>

export type ConsoleIssueSource = {
  getIssue: (args: ConsoleIssueRef) => Promise<MiotsuIssueGetResult>
  getProject: (args: Connection & { project: string }) => Promise<MiotsuProjectGetResult>
}

type Kept = { triedAt: number; facts: WorkIssue | null }

export class ConsoleIssues {
  private readonly kept = new BoundedMap<string, Kept>({ maxEntries: ISSUES_MAX })
  private readonly projects = new BoundedMap<
    string,
    { readAt: number; name: string; states: readonly MiotsuProjectState[] }
  >({ maxEntries: 100 })
  private readonly due = new Map<string, ConsoleIssueRef>()
  private reading: Promise<void> | null = null

  constructor(
    private readonly source: ConsoleIssueSource,
    /** An issue reads differently than before. */
    private readonly changed: () => void,
    private readonly now: () => number = Date.now
  ) {}

  /** What the last read said, asking for a newer one when it is due. */
  read(ref: ConsoleIssueRef, closedAt: number | null): WorkIssue | null {
    const key = keyOf(ref, ref.issue)
    const kept = this.kept.get(key)
    const now = this.now()
    const isSettled = closedAt !== null && now - closedAt > SETTLED_AFTER_MS
    if (!kept || now - kept.triedAt >= (isSettled ? CLOSED_EVERY_MS : OPEN_EVERY_MS)) {
      this.due.set(key, ref)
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
    for (const [key, ref] of this.due) {
      this.due.delete(key)
      const before = this.kept.get(key)?.facts ?? null
      this.kept.set(key, { triedAt: this.now(), facts: before })
      const read = await this.factsOf(ref).catch(() => null)
      if (read) {
        // What this read didn't get keeps its older value, which carries its own time.
        const facts = { ...before, ...read }
        this.kept.set(key, { triedAt: this.now(), facts })
        isChanged ||= !isSame(facts, before)
      }
    }
    if (isChanged) {
      this.changed()
    }
  }

  private async factsOf(ref: ConsoleIssueRef): Promise<WorkIssue | null> {
    const result = await this.source.getIssue(ref)
    if (!result.ok) {
      return null
    }
    const { issue } = result
    const readAt = this.now()
    const { state, project } = await this.placeOf(
      { ...ref, account: result.connection.account },
      issue
    )
    const type = WORK_ISSUE_STATES.find((known) => known === state?.stateType?.toLowerCase())
    const title = oneLine(issue.title)
    const name = state ? oneLine(state.name) : ''
    return {
      key: oneLine(issue.identifier),
      ...(title ? { title } : {}),
      ...(issue.webUrl ? { url: issue.webUrl } : {}),
      ...(project ? { project } : {}),
      ...(name ? { state: { name, ...(type ? { type } : {}) }, readAt } : {})
    }
  }

  private async placeOf(
    connection: Connection,
    issue: MiotsuIssue
  ): Promise<{ state?: MiotsuProjectState | undefined; project?: string }> {
    const project = issue.projectRef ?? issue.projectKey
    if (project === null) {
      return {}
    }
    const key = keyOf(connection, project)
    const kept = this.projects.get(key)
    const known = kept?.states.find((state) => state.id === issue.stateId)
    const before = kept ? { state: known, project: kept.name } : {}
    if (known && kept && this.now() - kept.readAt < PROJECT_EVERY_MS) {
      return before
    }
    const { installationId, apiOrigin, account } = connection
    const result = await this.source.getProject({ installationId, apiOrigin, account, project })
    if (!result.ok) {
      return before
    }
    const { states } = result.project
    const name = oneLine(result.project.name ?? '')
    this.projects.set(key, { readAt: this.now(), name, states })
    return { state: states.find((state) => state.id === issue.stateId), project: name }
  }
}

function keyOf({ installationId, apiOrigin, account }: Connection, id: string): string {
  return JSON.stringify([installationId, apiOrigin, account ?? null, id])
}

function oneLine(text: string): string {
  return sliceAtCodeUnitLimit(text.replace(/\s+/g, ' ').trim(), WORK_LIMITS.title)
}

function isSame(a: WorkIssue, b: WorkIssue | null): boolean {
  return JSON.stringify({ ...a, readAt: 0 }) === JSON.stringify({ ...b, readAt: 0 })
}
