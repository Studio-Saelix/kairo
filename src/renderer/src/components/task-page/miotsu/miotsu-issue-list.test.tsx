// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type {
  MiotsuIssue,
  MiotsuProjectCatalog
} from '../../../../../shared/miotsu/miotsu-issue-types'
import { MiotsuIssueList } from './miotsu-issue-list'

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
    assigneeUserId: 'ana',
    priority: 'high',
    parentId: null,
    labelIds: ['l1'],
    links: [],
    pullRequests: [
      {
        id: 'pr1',
        url: 'https://code.example.test/acme/app/pull/17',
        title: null,
        provider: null,
        state: 'open'
      }
    ],
    attachments: [{ id: 'a1', filename: 'notes.txt', contentType: 'text/plain', sizeBytes: 12 }],
    webUrl: null,
    version: 3,
    archived: false,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides
  }
}

function renderList(issues: MiotsuIssue[], selected: MiotsuIssue | null = null) {
  const onOpen = vi.fn()
  render(
    <MiotsuIssueList
      error={null}
      loading={false}
      loadingMore={false}
      nextCursor={null}
      truncated={false}
      issues={issues}
      project={PROJECT}
      selectedIssue={selected}
      onLoadMore={() => {}}
      onOpen={onOpen}
      onRetry={() => {}}
    />
  )
  return { onOpen }
}

it('renders the fields the instance advertises for each issue', () => {
  renderList([issue()])
  expect(screen.getByText('MKT-42')).toBeTruthy()
  expect(screen.getByText('Ship the integration contract')).toBeTruthy()
  expect(screen.getByText('In progress')).toBeTruthy()
  expect(screen.getByText('@ana')).toBeTruthy()
  expect(screen.getByText('bug')).toBeTruthy()
  expect(screen.getByTitle('Pull requests')).toBeTruthy()
  expect(screen.getByTitle('Attachments')).toBeTruthy()
})

it('opens the selected issue and marks its row current', () => {
  const one = issue()
  const two = issue({ id: '43', identifier: 'MKT-43', title: 'Second issue' })
  const { onOpen } = renderList([one, two], two)
  const row = screen.getByText('Second issue').closest('button')
  expect(row?.getAttribute('aria-current')).toBe('true')
  fireEvent.click(screen.getByText('Ship the integration contract'))
  expect(onOpen).toHaveBeenCalledWith(one)
})

it('shows an empty state that names the project filters', () => {
  renderList([])
  expect(screen.getByText('No Miotsu issues found')).toBeTruthy()
})
