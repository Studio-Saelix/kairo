import { describe, expect, it } from 'vitest'
import { buildMiotsuWorkspaceAssociation, readMiotsuWorkspaceLink } from './miotsu-workspace-link'
import type { MiotsuConnectionIdentity, MiotsuIssue } from './miotsu-issue-types'
import { workspaceAttachmentIdentity } from '../workspace-attachments/workspace-attachment-identity'
import {
  normalizeWorkspaceAttachment,
  normalizeWorkspaceAttachments
} from '../workspace-attachments/workspace-attachment-normalization'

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

function association() {
  return buildMiotsuWorkspaceAssociation({
    issue: ISSUE,
    connection: CONNECTION,
    repoId: 'repo-1'
  })
}

describe('Miotsu workspace association', () => {
  it('stores the durable issue, installation, API origin, project and source context', () => {
    const stored = association()
    const link = readMiotsuWorkspaceLink({
      linkedItems: stored.linkedItems,
      linkedWorkItem: stored.linkedWorkItem,
      linkedTaskSourceContext: stored.linkedTaskSourceContext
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

  it('stores exactly the link keys and drops injected credential fields', () => {
    const stored = association()
    const item = stored.linkedItems[0]!
    const raw = {
      ...item,
      token: 'miotsu_pat_this_must_not_be_stored',
      authorization: 'Bearer miotsu_pat_this_must_not_be_stored',
      headers: { 'x-api-key': 'miotsu_pat_this_must_not_be_stored' }
    }
    const normalized = normalizeWorkspaceAttachment(raw)
    const serialized = JSON.stringify(normalized)

    expect(Object.keys(stored).sort()).toEqual([
      'linkedItems',
      'linkedTaskSourceContext',
      'linkedWorkItem'
    ])
    expect(Object.keys(item).sort()).toEqual([
      'identifier',
      'miotsuApiOrigin',
      'miotsuIdentifier',
      'miotsuInstallationId',
      'miotsuIssueId',
      'miotsuProjectId',
      'miotsuProjectRef',
      'number',
      'provider',
      'taskSourceContext',
      'title',
      'type',
      'url'
    ])
    expect(serialized).not.toContain('miotsu_pat_this_must_not_be_stored')
    expect(serialized).not.toContain('authorization')
    expect(serialized).not.toContain('x-api-key')
    expect(normalized).not.toHaveProperty('token')
  })

  it('drops a web URL that is not HTTPS or carries userinfo', () => {
    for (const webUrl of [
      'http://miotsu.example.test/acme/issue/MKT-42',
      'https://user:pass@miotsu.example.test/acme/issue/MKT-42'
    ]) {
      const stored = buildMiotsuWorkspaceAssociation({
        issue: { ...ISSUE, webUrl },
        connection: CONNECTION
      })
      const link = readMiotsuWorkspaceLink({ linkedItems: stored.linkedItems })

      expect(link?.webUrl).toBeNull()
      expect(stored.linkedItems[0]?.url).toBeUndefined()
    }
  })

  it('rejects a stored link whose identifier is not tied to the durable identity', () => {
    const stored = association()
    const [item] = stored.linkedItems
    const link = readMiotsuWorkspaceLink({
      linkedItems: [{ ...item, miotsuIssueId: undefined }]
    })

    expect(link).toBeNull()
  })

  it('keeps the attachment identity stable across an identifier move', () => {
    const [item] = association().linkedItems
    const moved = {
      ...item!,
      identifier: 'OTH-1',
      miotsuIdentifier: 'OTH-1'
    }

    expect(workspaceAttachmentIdentity(moved)).toBe(workspaceAttachmentIdentity(item!))
  })

  it('preserves a Miotsu attachment on a host that knows the provider', () => {
    expect(normalizeWorkspaceAttachments(association().linkedItems)).toHaveLength(1)
  })

  it('drops an unknown provider without crashing, as an older host drops Miotsu', () => {
    const [item] = association().linkedItems

    // Why: an older host lacks the provider and hides the attachment; the raw JSON is lost only
    // when that host rewrites the workspace metadata.
    expect(normalizeWorkspaceAttachments([{ ...item, provider: 'miotsu-unknown' }])).toEqual([])
  })
})
