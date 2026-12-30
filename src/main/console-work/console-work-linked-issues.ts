// The issue a workspace was linked to in Kairo, whichever project tool it lives in. Another tool needs a
// case here and its name in CONSOLE_TOOLS.
import { getRepoRoutingConnectionId } from '../../shared/execution-host/execution-host'
import { parseGitHubIssueOrPRLink } from '../../shared/github/repositories/links'
import { getLinearOrganizationUrlKeyFromIssueUrl } from '../../shared/linear/links'
import { parseGitLabIssueOrMRLink } from '../../shared/new-workspace/gitlab-links'
import type { WorkspaceAttachmentMetadata } from '../../shared/workspace-attachments/workspace-attachment-legacy'
import { getWorkspaceAttachments } from '../../shared/workspace-attachments/workspace-attachments'
import { splitWorktreeId } from '../../shared/worktree/id'
import type { WorkspaceAttachment } from '../../shared/worktree/types'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { getLocalProjectWorktreeGitOptions } from '../workspaces/execution-host/project-runtime-git-options'
import { guardWslUncPathAccess } from '../wsl/filesystem/wsl-unc-access-gate'
import type { WorkIssue } from '../../../cloud/packages/connector-contract/src/work-messages'
import {
  CONSOLE_TOOLS,
  consoleIssue,
  type ConsoleIssueFacts,
  type ConsoleIssueLink
} from './console-work-issues'
import type { MiotsuIssueRef } from './console-work-miotsu-issues'

/** Where an issue lives, in the terms its tool's own calls take. */
export type IssuePlace =
  | { tool: 'github' | 'gitlab'; repoId: string; number: number; url: string | undefined }
  | {
      tool: 'linear'
      key: string
      workspaceId: string | undefined
      organization: string | null | undefined
    }
  | { tool: 'jira'; key: string; siteId: string | null | undefined }
  | { tool: 'miotsu'; ref: MiotsuIssueRef }

/** What Kairo knows of it by itself, and how to ask its tool. */
export type LinkedIssue = { issue: WorkIssue; link: ConsoleIssueLink; place: IssuePlace }
type RepoIssue = { number: number; title: string; url: string; state: string }

export type LinkedIssueSource = {
  github: (
    repoId: string,
    number: number,
    url: string | undefined
  ) => Promise<(RepoIssue & { stateReason?: string }) | null>
  gitlab: (repoId: string, number: number, url: string | undefined) => Promise<RepoIssue | null>
  linear: OrcaRuntimeService['linearGetIssue']
  jira: OrcaRuntimeService['jiraLookupIssueSummary']
  miotsu: (ref: MiotsuIssueRef) => ConsoleIssueLink
}

// Linear and Jira say what a state means in words of their own.
const STATE_TYPES: Readonly<Record<string, string>> = {
  triage: 'backlog',
  duplicate: 'canceled',
  new: 'unstarted',
  indeterminate: 'started',
  done: 'completed'
}

/** The first issue its workspace was linked to: the one its work began with. */
export function linkedIssueOf(
  store: { getWorktreeMeta: (worktreeId: string) => WorkspaceAttachmentMetadata | undefined },
  source: LinkedIssueSource,
  worktreeId: string
): LinkedIssue | null {
  const attached = getWorkspaceAttachments(store.getWorktreeMeta(worktreeId))
  const repoId = splitWorktreeId(worktreeId)?.repoId ?? ''
  for (const item of attached) {
    const found = item.type === 'issue' ? issueOf(item, item.repoId ?? repoId, source) : null
    if (found) {
      return found
    }
  }
  return null
}

function issueOf(
  item: WorkspaceAttachment,
  repoId: string,
  source: LinkedIssueSource
): LinkedIssue | null {
  const { provider, number, title, url } = item
  const context = item.taskSourceContext?.providerIdentity
  switch (provider) {
    case 'github':
      return linked({ tool: provider, repoId, number, url }, repoIssue(item), async () => {
        const read = await source.github(repoId, number, url)
        return read && { ...repoIssue(read), state: githubState(read) }
      })
    case 'gitlab':
      return linked({ tool: provider, repoId, number, url }, repoIssue(item), async () => {
        const read = await source.gitlab(repoId, number, url)
        return read && { ...repoIssue(read), state: read.state === 'closed' ? CLOSED : OPEN }
      })
    case 'linear': {
      const key = item.identifier ?? item.linearIdentifier
      if (!key) {
        return null
      }
      const workspaceId =
        item.linearWorkspaceId ??
        (context?.provider === 'linear' ? context.workspaceId : null) ??
        undefined
      const organization =
        item.linearOrganizationUrlKey ?? getLinearOrganizationUrlKeyFromIssueUrl(url)
      const place = { tool: provider, key, workspaceId, organization }
      return linked(place, { key, title, url }, async () => {
        const read = await readLinearIssue(source.linear, place)
        return read
          ? {
              key: read.identifier,
              title: read.title,
              url: read.url,
              project: read.project?.name ?? read.team.name,
              state: { name: read.state.name, type: typeOf(read.state.type) }
            }
          : null
      })
    }
    case 'jira': {
      const key = item.identifier ?? item.jiraIdentifier
      const siteId = context?.provider === 'jira' ? context.siteId : null
      if (!key) {
        return null
      }
      return linked({ tool: provider, key, siteId }, { key, title, url }, async () => {
        const read = siteId ? await source.jira(key, siteId) : null
        return (
          read && {
            key: read.key,
            title: read.title,
            url: read.url,
            project: read.project.name,
            state: { name: read.status.name, type: typeOf(read.status.categoryKey) }
          }
        )
      })
    }
    case 'miotsu': {
      const key = item.miotsuIdentifier ?? item.identifier
      const { miotsuInstallationId, miotsuApiOrigin, miotsuIssueId } = item
      if (!key || !miotsuInstallationId || !miotsuApiOrigin || !miotsuIssueId) {
        return null
      }
      const ref = {
        installationId: miotsuInstallationId,
        apiOrigin: miotsuApiOrigin,
        issue: miotsuIssueId
      }
      return {
        issue: consoleIssue(CONSOLE_TOOLS.miotsu, { key, title, url }),
        link: source.miotsu(ref),
        place: { tool: provider, ref }
      }
    }
    // Kairo links only pull requests from these.
    case 'bitbucket':
    case 'azure-devops':
    case 'gitea':
      return null
  }
}

function linked(
  place: IssuePlace,
  known: ConsoleIssueFacts,
  read: () => Promise<ConsoleIssueFacts | null>
): LinkedIssue {
  const tool = CONSOLE_TOOLS[place.tool]
  return {
    issue: consoleIssue(tool, known),
    place,
    link: {
      id: JSON.stringify([tool.id, ...placeKey(place, known.url)]),
      read: async () => {
        const facts = await read()
        return facts && consoleIssue(tool, facts)
      }
    }
  }
}

/** Without its workspace, the same key can belong to another one. */
export async function readLinearIssue(
  getIssue: LinkedIssueSource['linear'],
  { key, workspaceId, organization }: Extract<IssuePlace, { tool: 'linear' }>
): ReturnType<LinkedIssueSource['linear']> {
  const read = await getIssue(key, workspaceId)
  const isIt =
    workspaceId !== undefined ||
    !organization ||
    getLinearOrganizationUrlKeyFromIssueUrl(read?.url) === organization
  return isIt ? read : null
}

function placeKey(place: IssuePlace, url: string | null | undefined): unknown[] {
  switch (place.tool) {
    case 'github':
    case 'gitlab':
      return [place.url ?? place.repoId, place.number]
    case 'linear':
      return [place.workspaceId ?? place.organization, place.key]
    case 'jira':
      return [place.siteId ?? url, place.key]
    case 'miotsu':
      return [place.ref]
  }
}

const typeOf = (type: string): string => STATE_TYPES[type] ?? type

// GitHub and GitLab only know open and closed. Open says nothing about whether anyone began.
const OPEN = { name: 'Open' }
const CLOSED = { name: 'Closed', type: 'completed' }

export function githubState(read: {
  state: string
  stateReason?: string
}): ConsoleIssueFacts['state'] {
  if (read.state !== 'closed') {
    return OPEN
  }
  switch (read.stateReason) {
    case 'not_planned':
      return { name: 'Closed as not planned', type: 'canceled' }
    case 'duplicate':
      return { name: 'Closed as a duplicate', type: 'canceled' }
    case undefined:
    default:
      return CLOSED
  }
}

/** A number counts only inside its repository, so that is part of its key, and is its project. */
function repoIssue(issue: Pick<WorkspaceAttachment, 'number' | 'title' | 'url'>) {
  const { url = '' } = issue
  const slug = parseGitHubIssueOrPRLink(url)?.slug
  const project = slug ? `${slug.owner}/${slug.repo}` : parseGitLabIssueOrMRLink(url)?.slug.path
  return {
    key: `${project ?? ''}#${issue.number}`,
    title: issue.title,
    url: issue.url,
    project
  }
}

/** Reads through the sign-ins Kairo already has for each tool. */
export function linkedIssueSource(
  runtime: Pick<OrcaRuntimeService, 'getRepoIssue' | 'linearGetIssue' | 'jiraLookupIssueSummary'>,
  store: Pick<RuntimeStore, 'getRepo'> & Parameters<typeof getLocalProjectWorktreeGitOptions>[0],
  miotsu: LinkedIssueSource['miotsu']
): LinkedIssueSource {
  return {
    github: (repoId, number, url) =>
      runtime.getRepoIssue(
        `id:${repoId}`,
        number,
        url ? parseGitHubIssueOrPRLink(url)?.slug : undefined
      ),
    gitlab: async (repoId, number, url) => {
      const repo = store.getRepo(repoId)
      if (!repo) {
        return null
      }
      const options = getLocalProjectWorktreeGitOptions(store, repo)
      const connectionId = getRepoRoutingConnectionId(repo)
      const project = url ? parseGitLabIssueOrMRLink(url)?.slug : undefined
      // Never starts a stopped WSL: nobody asked for this read.
      return guardWslUncPathAccess(
        repo.path,
        async (): Promise<RepoIssue | null> => {
          if (project) {
            const { getWorkItemByProjectRef } =
              await import('../gitlab/work-items/work-item-queries')
            return getWorkItemByProjectRef(
              repo.path,
              project,
              number,
              'issue',
              connectionId,
              options
            )
          }
          const { getIssue: getGitLabIssue } = await import('../gitlab/issues/gitlab-issue-queries')
          return getGitLabIssue(repo.path, number, connectionId, options)
        },
        { wslDistro: options.wslDistro }
      )
    },
    linear: (id, workspaceId) => runtime.linearGetIssue(id, workspaceId),
    jira: (key, siteId) => runtime.jiraLookupIssueSummary(key, siteId),
    miotsu
  }
}
