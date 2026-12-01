import { describe, expect, it } from 'vitest'
import { buildMiotsuWorkspaceAssociation, readMiotsuWorkspaceLink } from './miotsu-workspace-link'
import type { MiotsuConnectionIdentity, MiotsuIssue } from './miotsu-issue-types'

const CONNECTION: MiotsuConnectionIdentity = {
  installationId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
  apiOrigin: 'https://miotsu.example.test',
  account: 'work'
}

const ISSUE: MiotsuIssue = {
  id: '42',
  projectId: '7',
  projectRef: 'acme.MKT',
  projectKey: 'MKT',
  identifier: 'MKT-42',
  title: 'Ship the integration contract',
  description: 'Write the portable specification and its fixtures.',
  stateId: '3',
  assigneeUserId: null,
  priority: 'high',
  parentId: null,
  labelIds: [],
  links: [],
  pullRequests: [],
  attachments: [],
  webUrl: 'https://miotsu.example.test/acme/issue/MKT-42',
  version: 1,
  archived: false,
  createdAt: '2026-11-20T10:00:00Z',
  updatedAt: '2026-11-30T12:00:00Z'
}

describe('Miotsu workspace association', () => {
  it('stores the durable issue, installation, API origin, project and source context', () => {
    const association = buildMiotsuWorkspaceAssociation({
      issue: ISSUE,
      connection: CONNECTION,
      repoId: 'repo-1'
    })
    const link = readMiotsuWorkspaceLink({
      linkedItems: association.linkedItems,
      linkedWorkItem: association.linkedWorkItem,
      linkedTaskSourceContext: association.linkedTaskSourceContext
    })

    expect(link).toMatchObject({
      issueId: '42',
      installationId: CONNECTION.installationId,
      apiOrigin: CONNECTION.apiOrigin,
      projectId: '7',
      projectRef: 'acme.MKT',
      identifier: 'MKT-42',
      title: ISSUE.title,
      webUrl: ISSUE.webUrl
    })
    expect(link?.taskSourceContext).toMatchObject({
      provider: 'miotsu',
      projectId: '7',
      repoId: 'repo-1',
      providerIdentity: {
        provider: 'miotsu',
        issueId: '42',
        installationId: CONNECTION.installationId,
        apiOrigin: CONNECTION.apiOrigin
      }
    })
  })

  it('never stores a credential or token in workspace metadata', () => {
    const token = 'miotsu_pat_this_must_not_be_stored'
    const association = buildMiotsuWorkspaceAssociation({ issue: ISSUE, connection: CONNECTION })
    const stored = JSON.stringify(association)

    expect(stored).not.toContain(token)
    expect(stored).not.toContain('token')
    expect(stored).not.toContain('authorization')
    expect(stored).not.toContain('x-api-key')
  })

  it('drops a web URL that is not HTTPS', () => {
    const association = buildMiotsuWorkspaceAssociation({
      issue: { ...ISSUE, webUrl: 'http://miotsu.example.test/acme/issue/MKT-42' },
      connection: CONNECTION
    })
    const link = readMiotsuWorkspaceLink({ linkedItems: association.linkedItems })

    expect(link?.webUrl).toBeNull()
    expect(association.linkedItems[0]?.url).toBeUndefined()
  })

  it('rejects a stored link whose identifier is not tied to the durable identity', () => {
    const association = buildMiotsuWorkspaceAssociation({ issue: ISSUE, connection: CONNECTION })
    const [item] = association.linkedItems
    const link = readMiotsuWorkspaceLink({
      linkedItems: [{ ...item, miotsuIssueId: undefined }]
    })

    expect(link).toBeNull()
  })
})
