import { beforeEach, expect, it, vi } from 'vitest'
import type { MiotsuIssueRef } from '../console-work/console-work-miotsu-issues'
import type { IssuePlace } from '../console-work/console-work-linked-issues'
import { runIssueAction, type IssueAction } from './console-issue-actions'
import { consoleIssueTool, type ConsoleIssueToolDeps } from './console-issue-tools'

const PR = 'https://github.com/studio/app/pull/812'
const APP_12 = 'https://github.com/studio/app/issues/12'
const GROUP_7 = 'https://gitlab.com/studio/web/app/-/issues/7'
const ref: MiotsuIssueRef = {
  installationId: 'i',
  apiOrigin: 'https://miotsu.test',
  account: 'a',
  issue: '42'
}
const places = {
  github: { tool: 'github', repoId: 'r', number: 12, url: APP_12 },
  gitlab: { tool: 'gitlab', repoId: 'r', number: 7, url: GROUP_7 },
  linear: { tool: 'linear', key: 'ENG-4', workspaceId: 'w', organization: null },
  jira: { tool: 'jira', key: 'WEB-9', siteId: 's' },
  miotsu: { tool: 'miotsu', ref }
} as const satisfies Record<IssuePlace['tool'], IssuePlace>

type Runtime = ConsoleIssueToolDeps['runtime']
const ok = async () => ({ ok: true as const })
const color = ''
const runtime = {
  updateRepoIssue: vi.fn<Runtime['updateRepoIssue']>(ok),
  addRepoIssueComment: vi.fn<Runtime['addRepoIssueComment']>(async () => ({
    ok: false,
    error: 'Locked'
  })),
  getRepoWorkItemDetails: vi.fn<Runtime['getRepoWorkItemDetails']>(),
  updateRepoPRDetails: vi.fn<Runtime['updateRepoPRDetails']>(ok),
  updateGitLabRepoIssue: vi.fn<Runtime['updateGitLabRepoIssue']>(ok),
  addGitLabRepoIssueComment: vi.fn<Runtime['addGitLabRepoIssueComment']>(),
  linearTeamStates: vi.fn<Runtime['linearTeamStates']>(async () => [
    { id: 'l1', name: 'Todo', type: 'unstarted', color, position: 0 },
    { id: 'l2', name: 'Doing', type: 'started', color, position: 1 }
  ]),
  linearUpdateIssue: vi.fn<Runtime['linearUpdateIssue']>(ok),
  linearAddIssueComment: vi.fn<Runtime['linearAddIssueComment']>(async () => ({
    ok: true,
    id: 'c'
  })),
  linearIssueAttachLink: vi.fn<Runtime['linearIssueAttachLink']>(),
  jiraListTransitions: vi.fn<Runtime['jiraListTransitions']>(async () => [
    { id: '31', name: 'Finish', to: { id: '5', name: 'Done', categoryKey: '', categoryName: '' } }
  ]),
  jiraUpdateIssue: vi.fn<Runtime['jiraUpdateIssue']>(ok),
  jiraAddIssueComment: vi.fn<Runtime['jiraAddIssueComment']>()
}
const connection = { installationId: 'i', apiOrigin: 'https://miotsu.test', account: 'a' }
const miotsuIssue = {
  id: '42',
  projectId: '5',
  projectRef: 'dev.KAI',
  projectKey: 'KAI',
  identifier: 'KAI-42',
  title: 'Usage page',
  description: '',
  stateId: 'todo',
  assigneeUserId: null,
  priority: null,
  parentId: null,
  labelIds: [],
  links: [],
  pullRequests: [],
  attachments: [],
  webUrl: null,
  version: 3,
  archived: false,
  createdAt: '',
  updatedAt: ''
}
const states = [
  { id: 'todo', name: 'Todo' },
  { id: 'doing', name: 'Doing' }
]
type Writes = ConsoleIssueToolDeps['miotsuWrites']
const miotsuWrites = {
  transitionIssue: vi.fn<Writes['transitionIssue']>(async () => ({
    ok: false,
    error: { code: 'conflict', message: 'It changed.' }
  })),
  createComment: vi.fn<Writes['createComment']>(),
  linkPullRequest: vi.fn<Writes['linkPullRequest']>()
}
const deps: ConsoleIssueToolDeps = {
  runtime,
  source: {
    github: async (_repo, number) => ({ number, title: 'Usage', url: APP_12, state: 'open' }),
    gitlab: async (_repo, number) => ({ number, title: 'Logs', url: GROUP_7, state: 'opened' }),
    linear: async () => ({
      id: 'uuid',
      workspaceId: 'w',
      identifier: 'ENG-4',
      title: 'Passkeys',
      url: '',
      state: { name: 'Todo', type: 'unstarted', color },
      team: { id: 't', name: 'Engineering', key: 'ENG' },
      labels: [],
      labelIds: [],
      priority: 0,
      updatedAt: ''
    }),
    jira: async () => ({
      id: '1',
      key: 'WEB-9',
      title: 'Search',
      url: '',
      project: { id: '1', key: 'WEB', name: 'Website' },
      issueType: { id: '1', name: 'Task' },
      status: { id: '3', name: 'In QA', categoryKey: '', categoryName: '' },
      labels: [],
      updatedAt: '',
      createdAt: ''
    })
  },
  miotsu: {
    getIssue: async () => ({ ok: true, connection, issue: miotsuIssue }),
    getProject: async () => ({
      ok: true,
      connection,
      project: {
        id: '5',
        ref: 'dev.KAI',
        key: 'KAI',
        name: 'Kairo',
        states,
        labels: [],
        issueTypes: [],
        webUrl: null
      }
    })
  },
  miotsuWrites
}
const moved = vi.fn()

const run = (place: IssuePlace, action: IssueAction) =>
  runIssueAction(
    { toolOf: (at, id) => consoleIssueTool(deps, at, id), moved },
    { pullRequests: [PR], issue: { known: { key: '#12' }, place }, worktreeId: null },
    action,
    'd1'
  )
const named = (key: string) => ({ workId: 'item:1', key })
const statesOf = async (place: IssuePlace, key: string) => {
  const opened = await run(place, { do: 'issue.open', ...named(key) })
  return opened.answer?.issue?.states.map(({ name }) => name)
}

beforeEach(() => vi.clearAllMocks())

it('offers where an issue can go next, in its own tool’s words', async () => {
  expect(await statesOf(places.github, 'studio/app#12')).toEqual([
    'Closed',
    'Closed as not planned'
  ])
  expect(await statesOf(places.gitlab, 'studio/web/app#7')).toEqual(['Closed'])
  expect(await statesOf(places.linear, 'ENG-4')).toEqual(['Doing'])
  expect(await statesOf(places.jira, 'WEB-9')).toEqual(['Done'])
  expect(await statesOf(places.miotsu, 'KAI-42')).toEqual(['Doing'])
})

it('moves it with each tool’s own call', async () => {
  const move = (place: IssuePlace, key: string, from: string, to: string) =>
    run(place, { do: 'issue.move', ...named(key), from, to })
  expect(await move(places.github, 'studio/app#12', 'Open', 'not_planned')).toEqual({ ok: true })
  const slug = { owner: 'studio', repo: 'app', host: 'github.com' }
  const closed = { state: 'closed', stateReason: 'not_planned' }
  expect(runtime.updateRepoIssue).toHaveBeenCalledWith('id:r', 12, closed, slug)
  await move(places.gitlab, 'studio/web/app#7', 'Open', 'completed')
  expect(runtime.updateGitLabRepoIssue).toHaveBeenCalledWith(
    'id:r',
    7,
    { state: 'closed' },
    expect.objectContaining({ path: 'studio/web/app' })
  )
  await move(places.linear, 'ENG-4', 'Todo', 'l2')
  expect(runtime.linearUpdateIssue).toHaveBeenCalledWith('uuid', { stateId: 'l2' }, 'w')
  await move(places.jira, 'WEB-9', 'In QA', '31')
  expect(runtime.jiraUpdateIssue).toHaveBeenCalledWith('WEB-9', { transitionId: '31' }, 's')
  expect(moved).toHaveBeenCalledTimes(4)

  // Miotsu refuses by the version it was read at.
  expect(await move(places.miotsu, 'KAI-42', 'Todo', 'doing')).toMatchObject({
    ok: false,
    answer: { message: 'It changed.' }
  })
  expect(miotsuWrites.transitionIssue).toHaveBeenCalledWith({
    ...ref,
    toStateId: 'doing',
    version: 3
  })
  expect(moved).toHaveBeenCalledTimes(4)
})

it('refuses a move from a state it has left, to one nobody offered, or of another issue', async () => {
  const move = { do: 'issue.move', ...named('ENG-4'), from: 'Todo', to: 'l2' } as const
  expect(await run(places.linear, { ...move, from: 'Backlog' })).toMatchObject({
    reason: 'changed',
    answer: { issue: { state: 'Todo' } }
  })
  expect(await run(places.linear, { ...move, to: 'l9' })).toMatchObject({ reason: 'changed' })
  expect(await run(places.linear, { ...move, key: 'ENG-5' })).toEqual({
    ok: false,
    reason: 'changed'
  })
  expect(runtime.linearUpdateIssue).not.toHaveBeenCalled()
})

it('never reaches a Jira issue whose site it doesn’t know', async () => {
  const place = { ...places.jira, siteId: null }
  const comment = { do: 'issue.comment', ...named('WEB-9'), text: 'Hello' } as const
  expect(await run(place, comment)).toMatchObject({ ok: false, reason: 'failed' })
  expect(runtime.jiraAddIssueComment).not.toHaveBeenCalled()
})

it('links a pull request of the same work: a line in it on GitHub, a link elsewhere', async () => {
  const details = (body: string) => ({
    item: {
      id: '1',
      type: 'pr' as const,
      number: 812,
      title: '',
      state: 'open' as const,
      url: PR,
      labels: [],
      updatedAt: '',
      author: null
    },
    body,
    comments: []
  })
  const link = { do: 'issue.link', ...named('studio/app#12'), url: PR } as const
  const slug = { owner: 'studio', repo: 'app', host: 'github.com' }
  runtime.getRepoWorkItemDetails.mockResolvedValueOnce(details('Adds it.\n'))
  expect(await run(places.github, link)).toEqual({ ok: true })
  const body = 'Adds it.\n\nCloses studio/app#12'
  expect(runtime.updateRepoPRDetails).toHaveBeenCalledWith('id:r', 812, { body }, slug)
  runtime.getRepoWorkItemDetails.mockResolvedValueOnce(details(body))
  expect(await run(places.github, link)).toEqual({ ok: true })
  expect(runtime.updateRepoPRDetails).toHaveBeenCalledTimes(1)

  await run(places.linear, { ...link, key: 'ENG-4' })
  expect(runtime.linearIssueAttachLink).toHaveBeenCalledWith({
    input: 'ENG-4',
    url: PR,
    workspaceId: 'w'
  })
  expect(await run(places.jira, { ...link, key: 'WEB-9' })).toMatchObject({ reason: 'invalid' })
  const other = `${PR}0`
  expect(await run(places.linear, { ...link, key: 'ENG-4', url: other })).toEqual({
    ok: false,
    reason: 'not_found'
  })
})
