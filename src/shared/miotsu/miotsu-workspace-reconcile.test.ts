import { describe, expect, it } from 'vitest'
import type { MiotsuIssue, MiotsuIssueGetResult } from './miotsu-issue-types'
import {
  buildMiotsuWorkspaceAssociation,
  readMiotsuWorkspaceLink,
  updateMiotsuWorkspaceLink
} from './miotsu-workspace-link'
import { reconcileMiotsuWorkspaceLink } from './miotsu-workspace-reconcile'

const CONNECTION = {
  installationId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
  apiOrigin: 'https://miotsu.example.test',
  account: 'work'
} as const

const ISSUE: MiotsuIssue = {
  id: '42',
  projectId: '7',
  projectRef: 'acme.MKT',
  projectKey: 'MKT',
  identifier: 'MKT-42',
  title: 'Ship the integration contract',
  description: '',
  stateId: '3',
  assigneeUserId: null,
  priority: null,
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

function storedMeta() {
  const association = buildMiotsuWorkspaceAssociation({ issue: ISSUE, connection: CONNECTION })
  return {
    linkedItems: association.linkedItems,
    linkedWorkItem: association.linkedWorkItem,
    linkedTaskSourceContext: association.linkedTaskSourceContext
  }
}

function found(issue: MiotsuIssue): MiotsuIssueGetResult {
  return { ok: true, connection: CONNECTION, issue }
}

describe('Miotsu link reconciliation', () => {
  it('resolves a matching durable issue', () => {
    const link = readMiotsuWorkspaceLink(storedMeta())!
    const result = reconcileMiotsuWorkspaceLink(link, found(ISSUE))

    expect(result.status).toBe('resolved')
    expect(result.link.issueId).toBe('42')
  })

  it('reports a move once and persists the new project and display forms', () => {
    const meta = storedMeta()
    const link = readMiotsuWorkspaceLink(meta)!
    const moved = {
      ...ISSUE,
      projectId: '8',
      projectRef: 'acme.OTH',
      projectKey: 'OTH',
      identifier: 'OTH-1',
      webUrl: 'https://miotsu.example.test/acme/issue/OTH-1'
    }

    const first = reconcileMiotsuWorkspaceLink(link, found(moved))

    expect(first.status).toBe('moved')
    if (first.status !== 'moved') {
      return
    }
    expect(first.previousIdentifier).toBe('MKT-42')
    expect(first.link).toMatchObject({
      issueId: '42',
      projectId: '8',
      projectRef: 'acme.OTH',
      identifier: 'OTH-1'
    })
    expect(first.notice).toContain('MKT-42')
    expect(first.notice).toContain('OTH-1')

    const updatedMeta = { ...meta, ...updateMiotsuWorkspaceLink(meta, first.link) }
    expect(readMiotsuWorkspaceLink(updatedMeta)).toMatchObject({
      issueId: '42',
      projectId: '8',
      projectRef: 'acme.OTH',
      identifier: 'OTH-1'
    })
    expect(updatedMeta.linkedItems?.[0]).toMatchObject({
      miotsuIssueId: '42',
      miotsuProjectId: '8',
      miotsuProjectRef: 'acme.OTH',
      identifier: 'OTH-1',
      taskSourceContext: {
        projectId: '8',
        providerIdentity: { provider: 'miotsu', issueId: '42', projectId: '8' }
      }
    })
    expect(updatedMeta.linkedTaskSourceContext).toMatchObject({ projectId: '8' })

    const second = reconcileMiotsuWorkspaceLink(readMiotsuWorkspaceLink(updatedMeta)!, found(moved))
    expect(second.status).toBe('resolved')
  })

  it('clears a stored project reference when the issue no longer has one', () => {
    const meta = storedMeta()
    const link = readMiotsuWorkspaceLink(meta)!
    const moved = { ...ISSUE, identifier: 'MKT-99', projectRef: null }

    const first = reconcileMiotsuWorkspaceLink(link, found(moved))
    expect(first.status).toBe('moved')
    if (first.status !== 'moved') {
      return
    }
    const updatedMeta = { ...meta, ...updateMiotsuWorkspaceLink(meta, first.link) }

    expect(updatedMeta.linkedItems?.[0]?.miotsuProjectRef).toBeUndefined()
    expect(readMiotsuWorkspaceLink(updatedMeta)?.projectRef).toBeNull()
  })

  it('marks the link broken when the durable issue is deleted', () => {
    const link = readMiotsuWorkspaceLink(storedMeta())!
    const result = reconcileMiotsuWorkspaceLink(link, {
      ok: false,
      error: { code: 'not_visible', status: 404, message: 'deleted' }
    })

    expect(result.status).toBe('broken')
    if (result.status === 'broken') {
      expect(result.message).toContain('MKT-42')
      expect(result.nextSteps.join(' ')).toMatch(/link a different Miotsu issue/i)
    }
  })

  it('keeps the link but reports the connection as unavailable on auth failure', () => {
    const link = readMiotsuWorkspaceLink(storedMeta())!
    const result = reconcileMiotsuWorkspaceLink(link, {
      ok: false,
      error: { code: 'reauth_required', message: 'Connect again' }
    })

    expect(result.status).toBe('unavailable')
    if (result.status === 'unavailable') {
      expect(result.link.issueId).toBe('42')
      expect(result.nextSteps.join(' ')).toMatch(/retry/i)
    }
  })

  it('treats a different durable id as a mismatch rather than silently using it', () => {
    const link = readMiotsuWorkspaceLink(storedMeta())!
    const result = reconcileMiotsuWorkspaceLink(
      link,
      found({ ...ISSUE, id: '43', identifier: 'MKT-43' })
    )

    expect(result.status).toBe('broken')
    if (result.status === 'broken') {
      expect(result.message).toContain('42')
      expect(result.message).toContain('43')
    }
  })
})
