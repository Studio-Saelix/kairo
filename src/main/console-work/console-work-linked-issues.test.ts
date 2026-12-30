import { expect, it, vi } from 'vitest'
import type { WorkspaceAttachment } from '../../shared/worktree/types'
import { linkedIssueOf, type LinkedIssueSource } from './console-work-linked-issues'

const APP_12 = 'https://github.com/studio/app/issues/12'
const GROUP_7 = 'https://gitlab.com/studio/web/app/-/issues/7'
const linear = {
  id: 'uuid',
  identifier: 'ENG-4',
  title: 'Passkeys',
  description: 'SECRET description',
  url: 'https://linear.app/studio/issue/ENG-4/passkeys',
  state: { name: 'Triage', type: 'triage', color: '' },
  team: { id: 't', name: 'Engineering', key: 'ENG' },
  labels: [],
  labelIds: [],
  priority: 0,
  updatedAt: ''
}
const jira = {
  id: '1',
  key: 'WEB-9',
  title: 'Search',
  description: 'SECRET description',
  url: 'https://studio.atlassian.net/browse/WEB-9',
  project: { id: '1', key: 'WEB', name: 'Website' },
  issueType: { id: '1', name: 'Task' },
  status: { id: '3', name: 'In QA', categoryKey: 'indeterminate', categoryName: 'In Progress' },
  labels: [],
  updatedAt: '',
  createdAt: ''
}

function source(overrides: Partial<LinkedIssueSource> = {}): LinkedIssueSource {
  return {
    github: async (_repo, number) => ({ number, title: 'Usage', url: APP_12, state: 'open' }),
    gitlab: async (_repo, number) => ({ number, title: 'Logs', url: GROUP_7, state: 'closed' }),
    linear: async () => linear,
    jira: async () => jira,
    miotsu: (ref) => ({ id: ref.issue, read: async () => null }),
    ...overrides
  }
}

function linkOf(items: WorkspaceAttachment[], from = source()) {
  const store = { getWorktreeMeta: () => ({ linkedItems: items }) }
  return linkedIssueOf(store, from, 'repo-1::/work/tree')
}

const context = (
  provider: 'jira' | 'linear',
  identity: Record<string, string>
): Pick<WorkspaceAttachment, 'taskSourceContext'> => ({
  taskSourceContext: {
    kind: 'task-source',
    provider,
    projectId: 'p',
    hostId: 'local',
    providerIdentity: { provider, ...identity }
  }
})

it('gives an issue of every tool the same shape, with the name of its tool', async () => {
  const github = linkOf([{ provider: 'github', type: 'issue', number: 12, url: APP_12 }])
  expect(github?.issue).toEqual({
    key: 'studio/app#12',
    tool: { id: 'github', name: 'GitHub' },
    url: APP_12,
    project: 'studio/app'
  })
  expect(await github?.link.read()).toMatchObject({ title: 'Usage', state: { name: 'Open' } })

  const gitlab = linkOf([{ provider: 'gitlab', type: 'issue', number: 7, url: GROUP_7 }])
  expect(await gitlab?.link.read()).toMatchObject({
    key: 'studio/web/app#7',
    tool: { name: 'GitLab' },
    project: 'studio/web/app',
    state: { name: 'Closed', type: 'completed' }
  })

  const fromLinear = linkOf([
    { provider: 'linear', type: 'issue', number: 0, identifier: 'ENG-4', linearWorkspaceId: 'w' }
  ])
  expect(fromLinear?.issue).toEqual({ key: 'ENG-4', tool: { id: 'linear', name: 'Linear' } })
  expect(await fromLinear?.link.read()).toMatchObject({
    project: 'Engineering',
    state: { name: 'Triage', type: 'backlog' }
  })

  const fromJira = linkOf([
    {
      provider: 'jira',
      type: 'issue',
      number: 0,
      identifier: 'WEB-9',
      url: jira.url,
      title: 'Search',
      ...context('jira', {
        siteId: 's',
        siteUrl: 'https://studio.atlassian.net',
        projectKey: 'WEB'
      })
    }
  ])
  expect(await fromJira?.link.read()).toMatchObject({
    project: 'Website',
    state: { name: 'In QA', type: 'started' }
  })
  expect(
    JSON.stringify([await fromLinear?.link.read(), await fromJira?.link.read()])
  ).not.toContain('SECRET')
})

it('says why GitHub closed an issue, and finds one linked only by its number', async () => {
  const github = vi.fn<LinkedIssueSource['github']>(async (_repo, number) => ({
    number,
    title: 'Usage',
    url: APP_12,
    state: 'closed',
    stateReason: 'not_planned'
  }))
  const found = linkOf([{ provider: 'github', type: 'issue', number: 12 }], source({ github }))
  expect(found?.issue).toEqual({ key: '#12', tool: { id: 'github', name: 'GitHub' } })
  expect(await found?.link.read()).toMatchObject({
    key: 'studio/app#12',
    state: { name: 'Closed as not planned', type: 'canceled' }
  })
  expect(github).toHaveBeenCalledWith('repo-1', 12, undefined)
})

it('never shows an issue of another Linear workspace that has the same key', async () => {
  const link = (organization: string) =>
    linkOf([
      {
        provider: 'linear',
        type: 'issue',
        number: 0,
        identifier: 'ENG-4',
        linearOrganizationUrlKey: organization
      }
    ])
  expect(await link('studio')?.link.read()).not.toBeNull()
  expect(await link('elsewhere')?.link.read()).toBeNull()
})

it('takes the issue its workspace was linked to first, and never a pull request', () => {
  const pullRequest: WorkspaceAttachment = { provider: 'github', type: 'pr', number: 3 }
  const [first, second]: WorkspaceAttachment[] = [
    { provider: 'linear', type: 'issue', number: 0, identifier: 'ENG-4' },
    { provider: 'github', type: 'issue', number: 12, url: APP_12 }
  ]
  expect(linkOf([pullRequest, first!, second!])?.issue.key).toBe('ENG-4')
  expect(linkOf([pullRequest])).toBeNull()
})
