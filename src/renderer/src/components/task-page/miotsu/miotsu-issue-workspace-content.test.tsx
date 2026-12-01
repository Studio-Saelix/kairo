// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type {
  MiotsuIssue,
  MiotsuProjectCatalog
} from '../../../../../shared/miotsu/miotsu-issue-types'
import type { MiotsuTransitionConflict } from './miotsu-issue-transition-control'
import { MiotsuIssueWorkspaceContent } from './miotsu-issue-workspace-content'

afterEach(cleanup)

const PROJECT: MiotsuProjectCatalog = {
  id: 'p1',
  ref: 'acme.MKT',
  key: 'MKT',
  name: 'Marketing',
  states: [
    { id: 's1', name: 'To do' },
    { id: 's2', name: 'In progress' }
  ],
  labels: [{ id: 'l1', name: 'bug' }],
  issueTypes: [],
  webUrl: null
}

const ISSUE: MiotsuIssue = {
  id: '42',
  projectId: 'p1',
  projectRef: 'acme.MKT',
  projectKey: 'MKT',
  identifier: 'MKT-42',
  title: 'Ship the integration contract',
  description: 'The contract body.',
  stateId: 's2',
  assigneeUserId: 'ana',
  priority: 'high',
  parentId: null,
  labelIds: ['l1'],
  links: [{ id: 'link1', kind: 'relates', targetIssueId: '41' }],
  pullRequests: [
    {
      id: 'pr1',
      url: 'https://code.example.test/acme/app/pull/17',
      title: 'Add contract',
      provider: null,
      state: 'open'
    }
  ],
  attachments: [{ id: 'a1', filename: 'notes.txt', contentType: 'text/plain', sizeBytes: 1536 }],
  webUrl: null,
  version: 3,
  archived: false,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z'
}

function props(overrides: Partial<Parameters<typeof MiotsuIssueWorkspaceContent>[0]> = {}) {
  return {
    commentAllowed: false,
    commentBlockedReason: 'This Miotsu instance does not advertise comments.create.',
    commentDraft: '',
    commentError: null,
    commentSubmitting: false,
    comments: [],
    commentsAllowed: false,
    commentsBlockedReason: 'This Miotsu instance does not advertise comments.read.',
    commentsError: null,
    commentsLoading: false,
    conflict: null,
    displayed: ISSUE,
    error: null,
    linkAllowed: false,
    linkBlockedReason: 'This Miotsu instance does not advertise pullRequests.link.',
    loading: false,
    onChangeState: vi.fn(),
    onClose: vi.fn(),
    onDismissConflict: vi.fn(),
    onLinkPullRequest: vi.fn(),
    onRefresh: vi.fn(),
    onRetryComments: vi.fn(),
    onRetryConflict: vi.fn(),
    onSubmitComment: vi.fn(),
    onUnlinkPullRequest: vi.fn(),
    prError: null,
    prPending: false,
    prUrl: '',
    project: PROJECT,
    setCommentDraft: vi.fn(),
    setPrUrl: vi.fn(),
    transitionAllowed: false,
    transitionBlockedReason: 'This Miotsu instance does not advertise issues.transition.',
    transitionError: null,
    transitionPending: false,
    ...overrides
  }
}

it('renders detail fields, link metadata and attachment metadata without URLs', () => {
  render(<MiotsuIssueWorkspaceContent {...props()} />)
  expect(screen.getByText('MKT-42')).toBeTruthy()
  expect(screen.getByText('Ship the integration contract')).toBeTruthy()
  expect(screen.getByText('The contract body.')).toBeTruthy()
  expect(screen.getByText('Add contract')).toBeTruthy()
  expect(screen.getByText('notes.txt')).toBeTruthy()
  expect(screen.getByText('1.5 KB')).toBeTruthy()
  expect(screen.getByText('relates · 41')).toBeTruthy()
  expect(screen.queryByText('https://code.example.test/acme/app/pull/17')).toBeNull()
})

it('hides every write affordance the manifest does not advertise and states why', () => {
  render(<MiotsuIssueWorkspaceContent {...props()} />)
  const state = screen.getByRole('combobox')
  expect(state.hasAttribute('disabled')).toBe(true)
  expect(state.getAttribute('title')).toMatch(/does not advertise issues.transition/)
  expect(screen.getByText(/does not advertise comments.create/)).toBeTruthy()
  expect(screen.queryByLabelText('Write a comment…')).toBeNull()
  expect(screen.queryByLabelText('Pull-request URL')).toBeNull()
})

it('surfaces a 412 as the current state and version with an explicit retry', () => {
  const onRetryConflict = vi.fn()
  const conflict: MiotsuTransitionConflict = { toStateId: 's1', version: 4, stateId: 's2' }
  render(
    <MiotsuIssueWorkspaceContent
      {...props({
        conflict,
        displayed: { ...ISSUE, version: 4 },
        onRetryConflict,
        transitionAllowed: true,
        transitionBlockedReason: null
      })}
    />
  )
  expect(screen.getByRole('alert').textContent).toMatch(/now In progress \(version 4\)/)
  fireEvent.click(screen.getByRole('button', { name: 'Retry with version 4' }))
  expect(onRetryConflict).toHaveBeenCalledTimes(1)
})
