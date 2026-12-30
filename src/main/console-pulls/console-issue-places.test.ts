import { beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../shared/repository/repo-types'
import { runPlaceAction, type ConsolePlaceDeps } from './console-issue-places'

const repo = (id: string, more: Partial<Repo> = {}): Repo => ({
  id,
  path: `/work/${id}`,
  displayName: id,
  badgeColor: '',
  addedAt: 0,
  ...more
})
const repos = [
  repo('app'),
  repo('app-copy'),
  repo('site'),
  repo('notes', { kind: 'folder' }),
  repo('theirs', { executionHostId: 'runtime:server' })
]

type Runtime = ConsolePlaceDeps['runtime']
const runtime = {
  detectHostedReviewProvider: vi.fn<Runtime['detectHostedReviewProvider']>(
    async (selector: string) => (selector === 'id:site' ? 'gitlab' : 'github')
  ),
  getRepoIssueSource: vi.fn<Runtime['getRepoIssueSource']>(async () => ({
    owner: 'studio',
    repo: 'app'
  })),
  createRepoIssue: vi.fn<Runtime['createRepoIssue']>(async () => ({
    ok: true,
    number: 13,
    url: 'https://github.com/studio/app/issues/13'
  })),
  createGitLabRepoIssue: vi.fn<Runtime['createGitLabRepoIssue']>(async () => ({
    ok: false,
    error: 'Not signed in'
  })),
  linearListTeams: vi.fn<Runtime['linearListTeams']>(async () => [
    { id: 't1', workspaceId: 'w1', workspaceName: 'Studio', name: 'Web', key: 'WEB' },
    { id: 't2', workspaceId: 'w2', workspaceName: 'Side', name: 'Web', key: 'WEB' }
  ]),
  linearCreateIssue: vi.fn<Runtime['linearCreateIssue']>(),
  jiraListProjects: vi.fn<Runtime['jiraListProjects']>(async () => [
    { id: '10', key: 'WEB', name: 'Website', siteId: 's', siteName: 'Studio' }
  ]),
  jiraListIssueTypes: vi.fn<Runtime['jiraListIssueTypes']>(async () => [
    { id: '1', name: 'Sub-task', subtask: true },
    { id: '2', name: 'Story' },
    { id: '3', name: 'Task' }
  ]),
  jiraCreateIssue: vi.fn<Runtime['jiraCreateIssue']>(async () => ({
    ok: true,
    id: '1',
    key: 'WEB-10',
    url: 'https://studio.atlassian.net/browse/WEB-10'
  }))
}
const deps: ConsolePlaceDeps = {
  runtime,
  repos: () => repos,
  miotsu: { listProjects: vi.fn() },
  miotsuWrites: { createIssue: vi.fn() },
  miotsuConnections: async () => []
}
const placesIn = async (tool: string) =>
  (await runPlaceAction(deps, { do: 'places.open', tool }, 'd1')).answer?.places
const make = (tool: string, place: string) =>
  runPlaceAction(deps, { do: 'issue.create', tool, place, title: 'Dark mode', text: 'Soon' }, 'd1')

beforeEach(() => vi.clearAllMocks())

it('lists each repository of this computer once, by where its issues go', async () => {
  expect(await placesIn('github')).toEqual([{ id: 'app-copy', name: 'studio/app' }])
  expect(await placesIn('gitlab')).toEqual([{ id: 'site', name: 'site' }])
  expect(await placesIn('unheard-of')).toEqual([])
})

it('names the account only where there are several', async () => {
  expect((await placesIn('linear'))?.map(({ name }) => name)).toEqual([
    'Web in Side',
    'Web in Studio'
  ])
  expect((await placesIn('jira'))?.map(({ name }) => name)).toEqual(['Website'])
})

it('makes an issue in a place it listed, and says where it is', async () => {
  expect(await make('github', 'app-copy')).toEqual({
    ok: true,
    answer: {
      made: { name: 'studio/app#13', url: 'https://github.com/studio/app/issues/13' }
    }
  })
  expect(runtime.createRepoIssue).toHaveBeenCalledWith('id:app-copy', 'Dark mode', 'Soon')
  expect(await make('jira', '["s","10"]')).toMatchObject({ answer: { made: { name: 'WEB-10' } } })
  expect(runtime.jiraCreateIssue).toHaveBeenCalledWith({
    siteId: 's',
    projectId: '10',
    issueTypeId: '3',
    title: 'Dark mode',
    description: 'Soon'
  })
})

it('refuses a place it never listed, and passes on why a tool won’t', async () => {
  expect(await make('github', 'theirs')).toEqual({ ok: false, reason: 'not_found' })
  expect(await make('github', 'site')).toEqual({ ok: false, reason: 'not_found' })
  expect(runtime.createRepoIssue).not.toHaveBeenCalled()
  expect(await make('gitlab', 'site')).toMatchObject({ answer: { message: 'Not signed in' } })
})
