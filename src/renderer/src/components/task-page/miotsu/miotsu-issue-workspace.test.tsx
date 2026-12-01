// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { MiotsuConnectionStatus } from '../../../../../shared/miotsu/miotsu-credential-types'
import type { MiotsuComment, MiotsuIssue } from '../../../../../shared/miotsu/miotsu-issue-types'
import { MiotsuIssueWorkspace } from './miotsu-issue-workspace'

const client = vi.hoisted(() => ({
  getMiotsuIssue: vi.fn(),
  listMiotsuIssueComments: vi.fn(),
  createMiotsuComment: vi.fn(),
  transitionMiotsuIssue: vi.fn(),
  linkMiotsuPullRequest: vi.fn(),
  unlinkMiotsuPullRequest: vi.fn(),
  newMiotsuIdempotencyKey: vi.fn(() => 'key-1')
}))

vi.mock('@/runtime/miotsu/runtime-miotsu-issue-client', () => client)

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(cleanup)

const CONNECTION: MiotsuConnectionStatus = {
  installationId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
  apiOrigin: 'https://miotsu.example.test',
  account: 'work',
  application: { id: 'miotsu', name: 'Miotsu' },
  apiBaseUrl: 'https://miotsu.example.test/api/integrations/saelix-connect/v1',
  webOrigin: 'https://miotsu.example.test',
  webBaseUrl: 'https://miotsu.example.test',
  level: 4,
  scopes: ['project:read', 'comment:read', 'comment:create'],
  projectIds: [],
  capabilities: [
    { name: 'issues.read', version: 1 },
    { name: 'comments.read', version: 1 },
    { name: 'comments.create', version: 1 }
  ],
  planningProfilePresent: true,
  tokenPrefix: null,
  expiresAt: null,
  connectedAt: '2026-12-01T00:00:00.000Z',
  lastVerifiedAt: '2026-12-01T00:00:00.000Z',
  credentialPresent: true
}

const ISSUE: MiotsuIssue = {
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
  updatedAt: '2026-12-01T00:00:00.000Z'
}

function comment(id: string, body: string): MiotsuComment {
  return {
    id,
    issueId: '42',
    body,
    author: { id: 'u1', name: 'Ana' },
    replyToId: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    version: 1,
    deleted: false,
    webUrl: null
  }
}

function page<T>(items: T[]) {
  return {
    ok: true as const,
    connection: {
      installationId: CONNECTION.installationId,
      apiOrigin: CONNECTION.apiOrigin,
      account: CONNECTION.account
    },
    page: {
      items,
      nextCursor: null,
      pagesFetched: 1,
      duplicatesSkipped: 0,
      invalidItemsSkipped: 0,
      truncated: false
    }
  }
}

const READ_ONLY_CONNECTION: MiotsuConnectionStatus = {
  ...CONNECTION,
  scopes: ['project:read'],
  projectIds: [],
  capabilities: [
    ...CONNECTION.capabilities,
    { name: 'issues.transition', version: 1 },
    { name: 'pullRequests.link', version: 1 }
  ]
}

it('keeps every write closed for a read-only token even when the manifest advertises it', async () => {
  client.getMiotsuIssue.mockResolvedValue({
    ok: true,
    connection: page([]).connection,
    issue: ISSUE
  })
  client.listMiotsuIssueComments.mockResolvedValue(page([]))

  render(
    <MiotsuIssueWorkspace
      connection={READ_ONLY_CONNECTION}
      issue={ISSUE}
      open
      project={null}
      selection={{
        installationId: READ_ONLY_CONNECTION.installationId,
        apiOrigin: READ_ONLY_CONNECTION.apiOrigin,
        account: READ_ONLY_CONNECTION.account
      }}
      target={{ kind: 'local' }}
      onClose={() => {}}
      onIssueUpdated={() => {}}
    />
  )

  const state = await screen.findByRole('combobox')
  expect(state.hasAttribute('disabled')).toBe(true)
  expect(state.getAttribute('title')).toMatch(/does not carry the scope/)
  expect(screen.queryByLabelText('Write a comment…')).toBeNull()
  expect(screen.queryByLabelText('Pull-request URL')).toBeNull()
  expect(client.transitionMiotsuIssue).not.toHaveBeenCalled()
})

it('shows a posted comment once after refresh, never as an optimistic duplicate', async () => {
  const first = comment('c1', 'First comment')
  const second = comment('c2', 'Second comment')
  client.getMiotsuIssue.mockResolvedValue({
    ok: true,
    connection: page([]).connection,
    issue: ISSUE
  })
  client.listMiotsuIssueComments
    .mockResolvedValueOnce(page([first]))
    .mockResolvedValueOnce(page([first, second]))
  client.createMiotsuComment.mockResolvedValue({
    ok: true,
    connection: page([]).connection,
    comment: second
  })

  render(
    <MiotsuIssueWorkspace
      connection={CONNECTION}
      issue={ISSUE}
      open
      project={null}
      selection={{
        installationId: CONNECTION.installationId,
        apiOrigin: CONNECTION.apiOrigin,
        account: CONNECTION.account
      }}
      target={{ kind: 'local' }}
      onClose={() => {}}
      onIssueUpdated={() => {}}
    />
  )

  expect(await screen.findByText('First comment')).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Write a comment…'), {
    target: { value: 'Second comment' }
  })
  fireEvent.click(screen.getByRole('button', { name: 'Comment' }))

  await waitFor(() => expect(screen.getAllByText('Second comment')).toHaveLength(1))
  expect(client.createMiotsuComment).toHaveBeenCalledWith(
    { kind: 'local' },
    expect.anything(),
    expect.objectContaining({ issue: '42', body: 'Second comment', idempotencyKey: 'key-1' })
  )
  expect(client.listMiotsuIssueComments).toHaveBeenCalledTimes(2)
})
