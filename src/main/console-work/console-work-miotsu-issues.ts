// Miotsu issues as the console shows them. An issue there only names its state by id, so the states and
// the name of its project come from a second read, kept for an hour.
import { BoundedMap } from '../../shared/collections/bounded-map'
import type {
  MiotsuIssue,
  MiotsuIssueGetResult,
  MiotsuProjectGetResult,
  MiotsuProjectState
} from '../../shared/miotsu/miotsu-issue-types'
import type { WorkIssue } from '../../../cloud/packages/connector-contract/src/work-messages'
import { CONSOLE_TOOLS, consoleIssue, type ConsoleIssueLink } from './console-work-issues'

const PROJECT_EVERY_MS = 60 * 60_000

export type MiotsuIssueRef = Readonly<{
  installationId: string
  apiOrigin: string
  account?: string
  issue: string
}>
type Connection = Omit<MiotsuIssueRef, 'issue'>

export type MiotsuIssueSource = {
  getIssue: (args: MiotsuIssueRef) => Promise<MiotsuIssueGetResult>
  getProject: (args: Connection & { project: string }) => Promise<MiotsuProjectGetResult>
}

export class ConsoleMiotsuIssues {
  private readonly projects = new BoundedMap<
    string,
    { readAt: number; name: string; states: readonly MiotsuProjectState[] }
  >({ maxEntries: 100 })

  constructor(
    private readonly source: MiotsuIssueSource,
    private readonly now: () => number = Date.now
  ) {}

  linkOf(ref: MiotsuIssueRef): ConsoleIssueLink {
    return { id: keyOf(ref, ref.issue), read: () => this.read(ref) }
  }

  private async read(ref: MiotsuIssueRef): Promise<WorkIssue | null> {
    const result = await this.source.getIssue(ref)
    if (!result.ok) {
      return null
    }
    const { issue } = result
    const { state, project } = await this.placeOf(
      { ...ref, account: result.connection.account },
      issue
    )
    return consoleIssue(CONSOLE_TOOLS.miotsu, {
      key: issue.identifier,
      title: issue.title,
      url: issue.webUrl,
      project,
      state: state && { name: state.name, type: state.stateType?.toLowerCase() }
    })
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
    const name = result.project.name ?? ''
    this.projects.set(key, { readAt: this.now(), name, states })
    return { state: states.find((state) => state.id === issue.stateId), project: name }
  }
}

function keyOf({ installationId, apiOrigin, account }: Connection, id: string): string {
  return JSON.stringify(['miotsu', installationId, apiOrigin, account ?? null, id])
}
