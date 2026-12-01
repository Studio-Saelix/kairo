import { describe, expect, it, vi } from 'vitest'
import type { MiotsuIssue, MiotsuIssueGetResult } from '../../shared/miotsu/miotsu-issue-types'
import { buildMiotsuWorkspaceAssociation } from '../../shared/miotsu/miotsu-workspace-link'
import type { RuntimeWorktreeRecord } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import type { RuntimeClient } from '../runtime/client'
import { resolveCurrentMiotsuIssue } from './miotsu-current-issue'

vi.mock('../workspace-selection/workspace-selector', () => ({
  resolveCurrentWorktreeSelector: vi.fn(async () => 'id:wt1')
}))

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

type Call = Readonly<{ method: string; params: unknown }>

function worktreeRecord(): RuntimeWorktreeRecord {
  const association = buildMiotsuWorkspaceAssociation({ issue: ISSUE, connection: CONNECTION })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the CLI reads only the stored link from this fake worktree.
  return { id: 'wt1', ...association } as unknown as RuntimeWorktreeRecord
}

function clientFor(issueResult: MiotsuIssueGetResult, calls: Call[]): RuntimeClient {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the resolver only calls `call`.
  return {
    call: async (method: string, params: unknown) => {
      calls.push({ method, params })
      const result =
        method === 'worktree.show'
          ? { worktree: worktreeRecord() }
          : method === 'miotsu.issue.get'
            ? issueResult
            : {}
      return { id: '1', ok: true, result, _meta: { runtimeId: 'runtime' } }
    }
  } as unknown as RuntimeClient
}

function setCalls(calls: Call[]): Call[] {
  return calls.filter((call) => call.method === 'worktree.set')
}

describe('Miotsu --current CLI resolution', () => {
  it('performs exactly one worktree.set when the issue moved', async () => {
    const calls: Call[] = []
    const moved = {
      ...ISSUE,
      identifier: 'OTH-1',
      projectId: '8',
      projectRef: 'acme.OTH'
    }
    const result = await resolveCurrentMiotsuIssue(
      clientFor({ ok: true, connection: CONNECTION, issue: moved }, calls),
      '/workspace'
    )

    expect(result.identifier).toBe('OTH-1')
    expect(result.notice).toContain('MKT-42')
    expect(setCalls(calls)).toHaveLength(1)
    expect(setCalls(calls)[0]?.params).toMatchObject({
      worktree: 'id:wt1',
      linkedTaskSourceContext: { projectId: '8' }
    })
  })

  it('performs no worktree.set when the durable issue is gone', async () => {
    const calls: Call[] = []

    await expect(
      resolveCurrentMiotsuIssue(
        clientFor(
          {
            ok: false,
            error: { code: 'not_visible', status: 404, message: 'deleted' }
          },
          calls
        ),
        '/workspace'
      )
    ).rejects.toMatchObject({ code: 'miotsu_link_broken' })
    expect(setCalls(calls)).toHaveLength(0)
  })

  it('performs no worktree.set when Miotsu returns a different durable id', async () => {
    const calls: Call[] = []

    await expect(
      resolveCurrentMiotsuIssue(
        clientFor({ ok: true, connection: CONNECTION, issue: { ...ISSUE, id: '43' } }, calls),
        '/workspace'
      )
    ).rejects.toMatchObject({ code: 'miotsu_link_broken' })
    expect(setCalls(calls)).toHaveLength(0)
  })

  it('performs no worktree.set when the stored issue still matches', async () => {
    const calls: Call[] = []

    const result = await resolveCurrentMiotsuIssue(
      clientFor({ ok: true, connection: CONNECTION, issue: ISSUE }, calls),
      '/workspace'
    )

    expect(result.identifier).toBe('MKT-42')
    expect(result.notice).toBeUndefined()
    expect(setCalls(calls)).toHaveLength(0)
  })
})
