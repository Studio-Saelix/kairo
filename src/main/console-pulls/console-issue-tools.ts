// What Kairo does with one issue in each project tool, in one shape. Another tool needs a case here.
import { parseGitHubIssueOrPRLink } from '../../shared/github/repositories/links'
import { parseGitLabIssueOrMRLink } from '../../shared/new-workspace/gitlab-links'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  githubState,
  readLinearIssue,
  type IssuePlace,
  type LinkedIssueSource
} from '../console-work/console-work-linked-issues'
import type { MiotsuIssueSource } from '../console-work/console-work-miotsu-issues'
import type { MiotsuIssueWriteService } from '../miotsu/issues/writes/miotsu-issue-write-service'

type Done = { ok: true } | { ok: false; error: string }
export type ConsoleReadIssue = {
  key: string
  title: string
  state: string
  /** Every state it can be moved to, its own included. */
  states: readonly { id: string; name: string }[]
  move: (to: string) => Promise<Done>
}
export type ConsoleIssueTool = {
  read: () => Promise<ConsoleReadIssue | null>
  comment: (text: string) => Promise<Done>
  link?: (pullRequest: string) => Promise<Done>
}

export type ConsoleIssueToolDeps = {
  runtime: Pick<
    OrcaRuntimeService,
    | 'updateRepoIssue'
    | 'addRepoIssueComment'
    | 'getRepoWorkItemDetails'
    | 'updateRepoPRDetails'
    | 'updateGitLabRepoIssue'
    | 'addGitLabRepoIssueComment'
    | 'linearTeamStates'
    | 'linearUpdateIssue'
    | 'linearAddIssueComment'
    | 'linearIssueAttachLink'
    | 'jiraListTransitions'
    | 'jiraUpdateIssue'
    | 'jiraAddIssueComment'
  >
  source: Pick<LinkedIssueSource, 'github' | 'gitlab' | 'linear' | 'jira'>
  miotsu: MiotsuIssueSource
  miotsuWrites: Pick<
    MiotsuIssueWriteService,
    'transitionIssue' | 'createComment' | 'linkPullRequest'
  >
}

type Place<Tool extends IssuePlace['tool']> = Extract<IssuePlace, { tool: Tool }>

const OPEN = { id: 'open', name: 'Open' }
const CLOSED = { id: 'completed', name: 'Closed' }
const NOT_PLANNED = { id: 'not_planned', name: 'Closed as not planned' }

export function consoleIssueTool(
  deps: ConsoleIssueToolDeps,
  place: IssuePlace,
  deliveryId: string
): ConsoleIssueTool {
  switch (place.tool) {
    case 'github':
      return onGitHub(deps, place)
    case 'gitlab':
      return onGitLab(deps, place)
    case 'linear':
      return inLinear(deps, place)
    case 'jira':
      return inJira(deps, place)
    case 'miotsu':
      return inMiotsu(deps, place, deliveryId)
  }
}

function onGitHub(
  { runtime, source }: ConsoleIssueToolDeps,
  { repoId, number, url }: { repoId: string; number: number; url: string | undefined }
): ConsoleIssueTool {
  const repo = `id:${repoId}`
  const slug = url ? parseGitHubIssueOrPRLink(url)?.slug : undefined
  const key = `${slug ? `${slug.owner}/${slug.repo}` : ''}#${number}`
  return {
    read: async () => {
      const issue = await source.github(repoId, number, url)
      return (
        issue && {
          key,
          title: issue.title,
          state: githubState(issue)?.name ?? '',
          states: [OPEN, CLOSED, NOT_PLANNED],
          move: (to) => {
            const change =
              to === OPEN.id
                ? { state: 'open' as const }
                : {
                    state: 'closed' as const,
                    stateReason:
                      to === NOT_PLANNED.id ? ('not_planned' as const) : ('completed' as const)
                  }
            return runtime.updateRepoIssue(repo, number, change, slug)
          }
        }
      )
    },
    comment: (text) => runtime.addRepoIssueComment(repo, number, text, slug, 'issue'),
    link: (pullRequest) => closeWith(runtime, repo, pullRequest, key)
  }
}

/** GitHub links the two by a line in the pull request, which also closes the issue with the merge. */
async function closeWith(
  runtime: ConsoleIssueToolDeps['runtime'],
  repo: string,
  pullRequest: string,
  key: string
): Promise<Done> {
  const link = parseGitHubIssueOrPRLink(pullRequest)
  const details = link
    ? await runtime.getRepoWorkItemDetails(repo, link.number, 'pr', link.slug, true)
    : null
  if (!link || !details) {
    return { ok: false, error: 'GitHub didn’t answer Kairo, or this sign-in can’t see it.' }
  }
  const line = `Closes ${key}`
  if (details.body.split('\n').some((said) => said.trim() === line)) {
    return { ok: true }
  }
  const body = [details.body.trimEnd(), line].filter(Boolean).join('\n\n')
  return runtime.updateRepoPRDetails(repo, link.number, { body }, link.slug)
}

function onGitLab(
  { runtime, source }: ConsoleIssueToolDeps,
  { repoId, number, url }: { repoId: string; number: number; url: string | undefined }
): ConsoleIssueTool {
  const repo = `id:${repoId}`
  const project = url ? parseGitLabIssueOrMRLink(url)?.slug : undefined
  return {
    read: async () => {
      const issue = await source.gitlab(repoId, number, url)
      return (
        issue && {
          key: `${project?.path ?? ''}#${number}`,
          title: issue.title,
          state: issue.state === 'closed' ? CLOSED.name : OPEN.name,
          states: [OPEN, CLOSED],
          move: (to) =>
            runtime.updateGitLabRepoIssue(
              repo,
              number,
              { state: to === OPEN.id ? 'opened' : 'closed' },
              project
            )
        }
      )
    },
    comment: (text) => runtime.addGitLabRepoIssueComment(repo, number, text, project)
  }
}

function inLinear(
  { runtime, source }: ConsoleIssueToolDeps,
  place: Place<'linear'>
): ConsoleIssueTool {
  const read = () => readLinearIssue(source.linear, place)
  return {
    read: async () => {
      const issue = await read()
      if (!issue) {
        return null
      }
      const { workspaceId } = issue
      return {
        key: issue.identifier,
        title: issue.title,
        state: issue.state.name,
        states: await runtime.linearTeamStates(issue.team.id, workspaceId),
        move: (stateId) => runtime.linearUpdateIssue(issue.id, { stateId }, workspaceId)
      }
    },
    comment: async (text) => {
      const issue = await read()
      return issue
        ? runtime.linearAddIssueComment(issue.id, text, issue.workspaceId)
        : { ok: false, error: 'Linear didn’t answer Kairo.' }
    },
    link: async (url) => {
      const issue = await read()
      if (!issue) {
        return { ok: false, error: 'Linear didn’t answer Kairo.' }
      }
      const { identifier: input, workspaceId } = issue
      await runtime.linearIssueAttachLink({ input, url, ...(workspaceId ? { workspaceId } : {}) })
      return { ok: true }
    }
  }
}

function inJira({ runtime, source }: ConsoleIssueToolDeps, place: Place<'jira'>): ConsoleIssueTool {
  const { key, siteId } = place
  return {
    read: async () => {
      // Without its site, the same key can belong to another one.
      const issue = siteId ? await source.jira(key, siteId) : null
      if (!siteId || !issue) {
        return null
      }
      const transitions = await runtime.jiraListTransitions(key, siteId, true)
      return {
        key: issue.key,
        title: issue.title,
        state: issue.status.name,
        states: transitions.map(({ id, to }) => ({ id, name: to.name })),
        move: (transitionId) => runtime.jiraUpdateIssue(key, { transitionId }, siteId)
      }
    },
    comment: (text) => runtime.jiraAddIssueComment(key, text, siteId ?? undefined)
  }
}

function inMiotsu(
  { miotsu, miotsuWrites }: ConsoleIssueToolDeps,
  { ref }: Place<'miotsu'>,
  deliveryId: string
): ConsoleIssueTool {
  const done = (result: { ok: true } | { ok: false; error: { message: string } }): Done =>
    result.ok ? { ok: true } : { ok: false, error: result.error.message }
  return {
    read: async () => {
      const found = await miotsu.getIssue(ref)
      const project = found.ok ? (found.issue.projectRef ?? found.issue.projectKey) : null
      if (!found.ok || project === null) {
        return null
      }
      const { issue, connection } = found
      const { installationId, apiOrigin } = ref
      const { account } = connection
      const read = await miotsu.getProject({ installationId, apiOrigin, account, project })
      if (!read.ok) {
        return null
      }
      const { states } = read.project
      return {
        key: issue.identifier,
        title: issue.title,
        state: states.find(({ id }) => id === issue.stateId)?.name ?? '',
        states,
        move: async (toStateId) =>
          done(await miotsuWrites.transitionIssue({ ...ref, toStateId, version: issue.version }))
      }
    },
    comment: async (body) =>
      done(await miotsuWrites.createComment({ ...ref, body, idempotencyKey: keyOf(deliveryId) })),
    link: async (url) => done(await miotsuWrites.linkPullRequest({ ...ref, url }))
  }
}

/** Sent again after a lost answer, Miotsu keeps the first. */
export const keyOf = (deliveryId: string): string => `kairo-console-${deliveryId}`
