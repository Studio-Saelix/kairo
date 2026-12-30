// Where a new issue can go in each project tool this computer is signed in to. The console sends back
// one of these ids, which is looked up here again, so it never names a place of its own making.
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../shared/execution-host/execution-host'
import { mapWithConcurrency } from '../../shared/concurrency/map-with-concurrency'
import type { MiotsuConnectionStatus } from '../../shared/miotsu/miotsu-credential-types'
import { isFolderRepo } from '../../shared/repository/repo-kind'
import type { Repo } from '../../shared/repository/repo-types'
import type { MiotsuIssueService } from '../miotsu/issues/miotsu-issue-service'
import type { MiotsuIssueWriteService } from '../miotsu/issues/writes/miotsu-issue-write-service'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  CONSOLE_PULL_LIMITS,
  type ConsoleMade
} from '../../../cloud/packages/connector-contract/src/console-pull-messages'
import type { ConsoleAction } from '../../../cloud/packages/connector-contract/src/console-action-messages'
import {
  refusedBecause,
  refusedSaying,
  type ConsoleOutcome
} from '../console-actions/console-action-outcome'
import { CONSOLE_TOOLS } from '../console-work/console-work-issues'
import { keyOf } from './console-issue-tools'

export type PlaceAction = Extract<ConsoleAction, { do: 'places.open' | 'issue.create' }>
type NewIssue = { title: string; text: string; deliveryId: string }
type Made = { ok: true; name: string; url: string | null } | { ok: false; error: string }
type Place = { id: string; name: string; create: (issue: NewIssue) => Promise<Made> }

export type ConsolePlaceDeps = {
  runtime: Pick<
    OrcaRuntimeService,
    | 'detectHostedReviewProvider'
    | 'getRepoIssueSource'
    | 'createRepoIssue'
    | 'createGitLabRepoIssue'
    | 'linearListTeams'
    | 'linearCreateIssue'
    | 'jiraListProjects'
    | 'jiraListIssueTypes'
    | 'jiraCreateIssue'
  >
  repos: () => readonly Repo[]
  miotsu: Pick<MiotsuIssueService, 'listProjects'>
  miotsuWrites: Pick<MiotsuIssueWriteService, 'createIssue'>
  miotsuConnections: () => Promise<readonly MiotsuConnectionStatus[]>
}

const REPOS_AT_ONCE = 4

export async function runPlaceAction(
  deps: ConsolePlaceDeps,
  action: PlaceAction,
  deliveryId: string
): Promise<ConsoleOutcome> {
  const places = await placesOf(deps, action.tool)
  if (action.do === 'places.open') {
    const shown = places
      .map(({ id, name }) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name))
    return { ok: true, answer: { places: shown.slice(0, CONSOLE_PULL_LIMITS.places) } }
  }
  const place = places.find(({ id }) => id === action.place)
  if (!place) {
    return refusedBecause('not_found')
  }
  const { title, text } = action
  const made = await place.create({ title, text, deliveryId })
  if (!made.ok) {
    return refusedSaying('invalid', made.error)
  }
  const answer = madeOf(made.name, made.url)
  return { ok: true, ...(answer ? { answer: { made: answer } } : {}) }
}

const madeOf = (name: string, url: string | null): ConsoleMade | null =>
  url && /^https?:\/\//.test(url) ? { name, url } : null

async function placesOf(deps: ConsolePlaceDeps, tool: string): Promise<Place[]> {
  switch (tool) {
    case CONSOLE_TOOLS.github.id:
    case CONSOLE_TOOLS.gitlab.id:
      return repositories(deps, tool)
    case CONSOLE_TOOLS.linear.id:
      return linearTeams(deps)
    case CONSOLE_TOOLS.jira.id:
      return jiraProjects(deps)
    case CONSOLE_TOOLS.miotsu.id:
      return miotsuProjects(deps)
    default:
      return []
  }
}

async function repositories(
  { runtime, repos }: ConsolePlaceDeps,
  tool: 'github' | 'gitlab'
): Promise<Place[]> {
  // A paired computer's projects are its own to report.
  const own = repos().filter(
    (repo) =>
      !isFolderRepo(repo) && parseExecutionHostId(getRepoExecutionHostId(repo))?.kind !== 'runtime'
  )
  const found = await mapWithConcurrency(own, REPOS_AT_ONCE, async (repo) => {
    const selector = `id:${repo.id}`
    const provider = await runtime.detectHostedReviewProvider(selector).catch(() => null)
    if (provider !== tool) {
      return null
    }
    // A fork's issues can go to the repository it came from, so it says which one that is.
    const slug =
      tool === 'github' ? await runtime.getRepoIssueSource(selector).catch(() => null) : null
    const name = slug ? `${slug.owner}/${slug.repo}` : repo.displayName
    const create = async ({ title, text }: NewIssue): Promise<Made> => {
      const made =
        tool === 'github'
          ? await runtime.createRepoIssue(selector, title, text)
          : await runtime.createGitLabRepoIssue(selector, title, text)
      return made.ok ? { ok: true, name: `${name}#${made.number}`, url: made.url } : made
    }
    return { id: repo.id, name, create }
  })
  const places = new Map(found.flatMap((place) => (place ? [[place.name, place] as const] : [])))
  return [...places.values()]
}

/** The account's name too where there are several. */
const nameIn = (
  name: string,
  account: string | undefined,
  accounts: ReadonlySet<unknown>
): string => (accounts.size > 1 && account ? `${name} in ${account}` : name)

async function linearTeams({ runtime }: ConsolePlaceDeps): Promise<Place[]> {
  const teams = await runtime.linearListTeams('all')
  const workspaces = new Set(teams.map(({ workspaceId }) => workspaceId))
  return teams.map(({ id, name, workspaceId, workspaceName }) => ({
    id: JSON.stringify([workspaceId ?? null, id]),
    name: nameIn(name, workspaceName, workspaces),
    create: async ({ title, text }) => {
      const made = await runtime.linearCreateIssue(id, title, text || undefined, workspaceId)
      return made.ok ? { ok: true, name: made.identifier, url: made.url } : made
    }
  }))
}

async function jiraProjects({ runtime }: ConsolePlaceDeps): Promise<Place[]> {
  const projects = await runtime.jiraListProjects('all')
  const sites = new Set(projects.map(({ siteId }) => siteId))
  return projects.map(({ id: projectId, name, siteId, siteName }) => ({
    id: JSON.stringify([siteId ?? null, projectId]),
    name: nameIn(name, siteName, sites),
    create: async ({ title, text }) => {
      const types = await runtime.jiraListIssueTypes(projectId, siteId, true)
      const type =
        types.find((entry) => entry.name === 'Task' && !entry.subtask) ??
        types.find((entry) => !entry.subtask)
      if (!type) {
        return { ok: false, error: 'Jira lists no kind of issue that can be made here.' }
      }
      const made = await runtime.jiraCreateIssue({
        ...(siteId ? { siteId } : {}),
        projectId,
        issueTypeId: type.id,
        title,
        ...(text ? { description: text } : {})
      })
      return made.ok ? { ok: true, name: made.key, url: made.url } : made
    }
  }))
}

async function miotsuProjects({
  miotsu,
  miotsuWrites,
  miotsuConnections
}: ConsolePlaceDeps): Promise<Place[]> {
  const connections = (await miotsuConnections()).filter((one) => one.credentialPresent)
  const accounts = new Set(connections.map((one) => `${one.apiOrigin} ${one.account}`))
  const lists = await Promise.all(
    connections.map(async ({ installationId, apiOrigin, account }): Promise<Place[]> => {
      const read = await miotsu.listProjects({
        installationId,
        apiOrigin,
        account,
        maxItems: CONSOLE_PULL_LIMITS.places
      })
      return (read.ok ? read.page.items : []).flatMap(({ ref, key, name }) => {
        const project = ref ?? key
        return project === null
          ? []
          : [
              {
                id: JSON.stringify([installationId, apiOrigin, account, project]),
                name: nameIn(name ?? project, new URL(apiOrigin).host, accounts),
                create: async ({ title, text, deliveryId }) => {
                  const made = await miotsuWrites.createIssue({
                    installationId,
                    apiOrigin,
                    account,
                    project,
                    title,
                    ...(text ? { description: text } : {}),
                    idempotencyKey: keyOf(deliveryId)
                  })
                  return made.ok
                    ? { ok: true, name: made.issue.identifier, url: made.issue.webUrl }
                    : { ok: false, error: made.error.message }
                }
              }
            ]
      })
    })
  )
  return lists.flat()
}
