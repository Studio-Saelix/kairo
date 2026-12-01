import { describe, expect, it, vi } from 'vitest'
import type {
  MiotsuIssue,
  MiotsuIssueGetResult
} from '../../../../shared/miotsu/miotsu-issue-types'
import {
  buildMiotsuWorkspaceAssociation,
  readMiotsuWorkspaceLink
} from '../../../../shared/miotsu/miotsu-workspace-link'
import {
  applyMiotsuCurrentIssueResolution,
  resolveMiotsuCurrentIssueFromMeta
} from './miotsu-current-issue'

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

describe('Miotsu --current resolution', () => {
  it('resolves after a restart from the stored durable id, not the stored identifier', async () => {
    const fetchIssue = vi.fn(async () => found(ISSUE))

    const resolution = await resolveMiotsuCurrentIssueFromMeta(storedMeta(), fetchIssue)

    expect(resolution.status).toBe('resolved')
    expect(fetchIssue).toHaveBeenCalledWith({
      installationId: CONNECTION.installationId,
      apiOrigin: CONNECTION.apiOrigin,
      issueId: '42'
    })
  })

  it('reports a moved identifier once and persists the new project and display forms', async () => {
    const meta = storedMeta()
    const moved = {
      ...ISSUE,
      id: '42',
      projectId: '8',
      projectRef: 'acme.OTH',
      projectKey: 'OTH',
      identifier: 'OTH-1',
      webUrl: 'https://miotsu.example.test/acme/issue/OTH-1'
    }

    const first = await resolveMiotsuCurrentIssueFromMeta(meta, async () => found(moved))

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

    const update = applyMiotsuCurrentIssueResolution(meta, first)
    expect(update).not.toBeNull()
    const updatedMeta = { ...meta, ...update }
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

    const second = await resolveMiotsuCurrentIssueFromMeta(updatedMeta, async () => found(moved))
    expect(second.status).toBe('resolved')
  })

  it('clears a stored project reference when the issue no longer has one', async () => {
    const meta = storedMeta()
    const moved = { ...ISSUE, identifier: 'MKT-99', projectRef: null }

    const first = await resolveMiotsuCurrentIssueFromMeta(meta, async () => found(moved))
    expect(first.status).toBe('moved')
    if (first.status !== 'moved') {
      return
    }
    const update = applyMiotsuCurrentIssueResolution(meta, first)
    const updatedMeta = { ...meta, ...update }

    expect(updatedMeta.linkedItems?.[0]?.miotsuProjectRef).toBeUndefined()
    expect(readMiotsuWorkspaceLink(updatedMeta)?.projectRef).toBeNull()
  })

  it('marks the link broken with an actionable message when the durable issue is deleted', async () => {
    const resolution = await resolveMiotsuCurrentIssueFromMeta(storedMeta(), async () => ({
      ok: false,
      error: {
        code: 'not_visible',
        status: 404,
        message: 'Issue 42 was deleted'
      }
    }))

    expect(resolution.status).toBe('broken')
    if (resolution.status !== 'broken') {
      return
    }
    expect(resolution.link.issueId).toBe('42')
    expect(resolution.message).toContain('MKT-42')
    expect(resolution.nextSteps.join(' ')).toMatch(/link a different Miotsu issue/i)
  })

  it('keeps the link but reports the connection as unavailable when the read fails for auth', async () => {
    const resolution = await resolveMiotsuCurrentIssueFromMeta(storedMeta(), async () => ({
      ok: false,
      error: { code: 'reauth_required', message: 'Connect again' }
    }))

    expect(resolution.status).toBe('unavailable')
    if (resolution.status === 'unavailable') {
      expect(resolution.link.issueId).toBe('42')
      expect(resolution.nextSteps.join(' ')).toMatch(/retry/i)
    }
  })

  it('treats a different durable id as a mismatch rather than silently using it', async () => {
    const resolution = await resolveMiotsuCurrentIssueFromMeta(storedMeta(), async () =>
      found({ ...ISSUE, id: '43', identifier: 'MKT-43' })
    )

    expect(resolution.status).toBe('broken')
    if (resolution.status === 'broken') {
      expect(resolution.message).toContain('42')
      expect(resolution.message).toContain('43')
    }
  })

  it('reports a workspace that is not linked to Miotsu', async () => {
    const resolution = await resolveMiotsuCurrentIssueFromMeta({})
    expect(resolution.status).toBe('not_linked')
  })
})
