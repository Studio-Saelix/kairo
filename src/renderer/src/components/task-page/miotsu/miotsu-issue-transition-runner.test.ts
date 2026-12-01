import { describe, expect, it, vi } from 'vitest'
import type { MiotsuIssue } from '../../../../../shared/miotsu/miotsu-issue-types'
import { runMiotsuTransition } from './miotsu-issue-transition-runner'

const SELECTION = {
  installationId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
  apiOrigin: 'https://miotsu.example.test',
  account: 'work'
}
const TARGET = { kind: 'local' as const }

function issue(overrides: Partial<MiotsuIssue> = {}): MiotsuIssue {
  return {
    id: '42',
    projectId: 'p1',
    projectRef: 'acme.MKT',
    projectKey: 'MKT',
    identifier: 'MKT-42',
    title: 'Ship the integration contract',
    description: 'Body',
    stateId: 's2',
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
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides
  }
}

describe('Miotsu issue transition runner', () => {
  it('sends the displayed version and applies a successful transition', async () => {
    const updated = issue({ stateId: 's1', version: 4 })
    const transition = vi.fn(async () => ({ ok: true as const, issue: updated }))
    const getIssue = vi.fn(async () => ({ ok: true as const, issue: updated }))

    const outcome = await runMiotsuTransition(
      { target: TARGET, selection: SELECTION, issue: issue(), toStateId: 's1', version: 3 },
      { getIssue, transition }
    )

    expect(transition).toHaveBeenCalledWith(TARGET, SELECTION, {
      issue: '42',
      toStateId: 's1',
      version: 3
    })
    expect(getIssue).not.toHaveBeenCalled()
    expect(outcome).toEqual({ kind: 'applied', issue: updated })
  })

  it('re-reads after a 412 and never retries against the fresh version', async () => {
    const stale = issue()
    const current = issue({ stateId: 's3', version: 4 })
    const conflictError = {
      code: 'precondition_failed' as const,
      message: 'The Miotsu issue changed since it was read.'
    }
    const transition = vi.fn(async () => ({ ok: false as const, error: conflictError }))
    const getIssue = vi.fn(async () => ({ ok: true as const, issue: current }))

    const outcome = await runMiotsuTransition(
      {
        target: TARGET,
        selection: SELECTION,
        issue: stale,
        toStateId: 's1',
        version: stale.version
      },
      { getIssue, transition }
    )

    expect(transition).toHaveBeenCalledTimes(1)
    expect(getIssue).toHaveBeenCalledWith(TARGET, SELECTION, '42')
    expect(outcome).toEqual({ kind: 'conflict', toStateId: 's1', issue: current })
  })

  it('uses the conflict version for the explicit retry', async () => {
    const current = issue({ stateId: 's3', version: 5 })
    const applied = issue({ stateId: 's1', version: 6 })
    const transition = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'precondition_failed', message: 'stale' }
      })
      .mockResolvedValueOnce({ ok: true, issue: applied })
    const getIssue = vi.fn(async () => ({ ok: true as const, issue: current }))

    const first = await runMiotsuTransition(
      { target: TARGET, selection: SELECTION, issue: issue(), toStateId: 's1', version: 3 },
      { getIssue, transition }
    )
    expect(first.kind).toBe('conflict')
    if (first.kind !== 'conflict') {
      return
    }

    const retried = await runMiotsuTransition(
      {
        target: TARGET,
        selection: SELECTION,
        issue: first.issue,
        toStateId: first.toStateId,
        version: first.issue.version
      },
      { getIssue, transition }
    )
    expect(transition).toHaveBeenLastCalledWith(TARGET, SELECTION, {
      issue: '42',
      toStateId: 's1',
      version: 5
    })
    expect(retried).toEqual({ kind: 'applied', issue: applied })
  })
})
