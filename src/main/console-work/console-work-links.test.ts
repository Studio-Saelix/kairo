import { expect, it, vi } from 'vitest'
import type { PRInfo } from '../../shared/github/pull-requests/pull-request-types'
import type { MiotsuIssue } from '../../shared/miotsu/miotsu-issue-types'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { ConsoleIssues } from './console-work-issues'
import { ConsoleMiotsuIssues, type MiotsuIssueSource } from './console-work-miotsu-issues'
import { readConsoleObjectives } from './console-work-orchestration'
import { consolePullRequests } from './console-work-pull-requests'
import { consoleObjectiveRecords, fittingConsoleRecords } from './console-work-records'

const MINUTE = 60_000
const URL_812 = 'https://github.com/studio/app/pull/812'
const MIOTSU = { id: 'miotsu', name: 'Miotsu' }
const REF = { installationId: 'i', apiOrigin: 'https://miotsu.test', issue: '42' }

function pullRequest(overrides: Partial<PRInfo> = {}): PRInfo {
  return {
    number: 812,
    title: 'Sign in\n with a passkey',
    state: 'open',
    url: URL_812,
    checksStatus: 'failure',
    updatedAt: '2026-12-26T00:00:00Z',
    mergeable: 'MERGEABLE',
    reviewDecision: 'CHANGES_REQUESTED',
    ...overrides
  }
}

function issue(stateId: string): MiotsuIssue {
  return {
    id: '42',
    projectId: '5',
    projectRef: 'dev.KAI',
    projectKey: 'KAI',
    identifier: 'KAI-42',
    title: 'Usage page',
    description: 'SECRET description',
    stateId,
    assigneeUserId: 'SECRET person',
    priority: null,
    parentId: null,
    labelIds: [],
    links: [],
    pullRequests: [],
    attachments: [],
    webUrl: 'https://miotsu.test/dev/KAI/42',
    version: 1,
    archived: false,
    createdAt: '',
    updatedAt: ''
  }
}

function miotsu(): { source: MiotsuIssueSource; state: { id: string; isDown: boolean } } {
  const connection = { installationId: 'i', apiOrigin: 'https://miotsu.test', account: 'a' }
  const state = { id: 'doing', isDown: false }
  const down = { ok: false as const, error: { code: 'transport' as const, message: 'down' } }
  return {
    state,
    source: {
      getIssue: vi.fn(async () =>
        state.isDown ? down : { ok: true as const, connection, issue: issue(state.id) }
      ),
      getProject: vi.fn(async () => ({
        ok: true as const,
        connection,
        project: {
          id: '5',
          ref: 'dev.KAI',
          key: 'KAI',
          name: 'Kairo',
          states: [
            { id: 'doing', name: 'In Progress', stateType: 'started' },
            { id: 'done', name: 'Shipped', stateType: 'completed' },
            { id: 'odd', name: 'Parked', stateType: 'somewhere-else' }
          ],
          labels: [],
          issueTypes: [],
          webUrl: null
        }
      }))
    }
  }
}

it('adds what Kairo last read from GitHub, the newest read first', () => {
  const read = consolePullRequests({
    a: { data: pullRequest(), fetchedAt: 20 },
    b: { data: pullRequest({ title: 'Older', checksStatus: 'success' }), fetchedAt: 10 },
    c: { data: null, fetchedAt: 30 }
  })
  expect(read({ ref: 'studio/app#812', url: URL_812, state: 'draft' })).toEqual({
    ref: 'studio/app#812',
    url: URL_812,
    state: 'open',
    title: 'Sign in with a passkey',
    checks: 'failure',
    review: 'changes_requested',
    conflicts: false,
    readAt: 20
  })
  const unread = { ref: 'studio/app#1', url: 'https://github.com/studio/app/pull/1' }
  expect(read(unread)).toEqual(unread)
})

it('leaves out what GitHub has not said yet', () => {
  const read = consolePullRequests({
    a: { data: pullRequest({ mergeable: 'UNKNOWN', reviewDecision: null }), fetchedAt: 1 }
  })({ ref: 'r', url: URL_812 })
  expect(read).not.toHaveProperty('conflicts')
  expect(read).not.toHaveProperty('review')
})

it('reads an issue in the background, then again only when it is due', async () => {
  let now = 0
  const changed = vi.fn()
  const { source, state } = miotsu()
  const link = new ConsoleMiotsuIssues(source, () => now).linkOf(REF)
  const issues = new ConsoleIssues(changed, () => now)
  expect(issues.read(link, null)).toBeNull()
  await issues.settled()
  const first = {
    key: 'KAI-42',
    tool: MIOTSU,
    title: 'Usage page',
    url: 'https://miotsu.test/dev/KAI/42',
    project: 'Kairo',
    state: { name: 'In Progress', type: 'started' },
    readAt: 0
  }
  expect(issues.read(link, null)).toEqual(first)
  expect(changed).toHaveBeenCalledTimes(1)

  now = 5 * MINUTE
  issues.read(link, null)
  await issues.settled()
  // The same facts, confirmed: nothing to report at once.
  expect(changed).toHaveBeenCalledTimes(1)
  expect(issues.read(link, null)).toEqual({ ...first, readAt: now })

  state.id = 'done'
  now = 10 * MINUTE
  issues.read(link, null)
  await issues.settled()
  expect(changed).toHaveBeenCalledTimes(2)
  expect(issues.read(link, null)?.state).toEqual({ name: 'Shipped', type: 'completed' })
  expect(source.getProject).toHaveBeenCalledTimes(1)

  // Long after its work closed, an issue is hardly read.
  now = 120 * MINUTE
  issues.read(link, 10 * MINUTE)
  await issues.settled()
  expect(source.getIssue).toHaveBeenCalledTimes(3)
})

it('keeps the last known state, with its time, while Miotsu is away', async () => {
  let now = 1
  const { source, state } = miotsu()
  const link = new ConsoleMiotsuIssues(source, () => now).linkOf(REF)
  const issues = new ConsoleIssues(
    () => {},
    () => now
  )
  state.id = 'odd'
  issues.read(link, null)
  await issues.settled()
  state.isDown = true
  now = 60 * MINUTE
  issues.read(link, null)
  await issues.settled()
  expect(issues.read(link, null)).toMatchObject({ state: { name: 'Parked' }, readAt: 1 })
  expect(issues.read(link, null)?.state).not.toHaveProperty('type')
})

it('ties an objective step to its issue and the pull request Kairo saw it open', () => {
  const db = new OrchestrationDb(':memory:')
  const run = db.runs.createRun({
    objective: 'Usage',
    coordinatorHandle: 't',
    coordinatorPaneKey: null
  })
  const task = db.tasks.createTask({
    runId: run.id,
    spec: 'SECRET line\nIdentifier: KAI-42',
    taskTitle: 'Add the page'
  })
  const at = new Date(0).toISOString()
  const key = `'i', 'https://miotsu.test', 'a', 'o', 1`
  db.db.exec(`
    INSERT INTO miotsu_objective_runs (installation_id, api_origin, account, objective_id, revision,
      graph_version, principal_id, run_id, execution_ref, claim_key, branch, execution_target,
      objective_version, objective_status,
      connection_state, created_at, updated_at)
    VALUES (${key}, 'g', 'p', '${run.id}', 'x', 'k', 'b', 'local', 1, 'executing', 'connected', '${at}', '${at}');
    INSERT INTO miotsu_objective_issue_bindings (installation_id, api_origin, account, objective_id,
      revision, issue_id, issue_kind, run_id, task_id, repository, base_branch, created_at, updated_at)
    VALUES (${key}, 42, 'implementation', '${run.id}', '${task.id}', 'studio/app', 'main', '${at}', '${at}');
    INSERT INTO miotsu_objective_issue_evidence (installation_id, api_origin, account, objective_id,
      revision, issue_id, task_id, payload, observed_at, updated_at)
    VALUES (${key}, 42, '${task.id}', '${JSON.stringify({
      implementation: { prRefs: [{ url: URL_812 }, { url: 'https://elsewhere.test/SECRET' }] },
      limitations: ['SECRET note']
    })}', '${at}', '${at}');`)
  const [read] = readConsoleObjectives(db, 0)
  db.close()
  expect(read?.tasks[0]).toMatchObject({
    issueRef: { ...REF, account: 'a' },
    pullRequests: [{ ref: 'studio/app#812', url: URL_812 }]
  })
  const records = consoleObjectiveRecords(
    read!.objective,
    read!.tasks,
    () => null,
    consolePullRequests({ a: { data: pullRequest(), fetchedAt: 5 } })
  )
  expect(JSON.stringify(records)).not.toContain('SECRET')
  expect(fittingConsoleRecords(records)).toMatchObject({
    leftOut: 0,
    records: [
      { tool: MIOTSU },
      { issue: { key: 'KAI-42', tool: MIOTSU }, pullRequests: [{ checks: 'failure', readAt: 5 }] }
    ]
  })
})

it("finds the workspace of a step's newest worker", () => {
  const db = new OrchestrationDb(':memory:')
  const run = db.runs.createRun({
    objective: 'x',
    coordinatorHandle: 't',
    coordinatorPaneKey: null
  })
  const task = db.tasks.createTask({ runId: run.id, spec: 'Page' })
  const at = new Date(0).toISOString()
  db.db.exec(`
    INSERT INTO miotsu_objective_runs (installation_id, api_origin, account, objective_id, revision,
      graph_version, principal_id, run_id, execution_ref, claim_key, branch, execution_target,
      objective_version, objective_status,
      connection_state, created_at, updated_at)
    VALUES ('i', 'https://miotsu.test', 'a', 'o', 1, 'g', 'p', '${run.id}', 'x', 'k', 'b', 'local',
      1, 'executing', 'connected', '${at}', '${at}');`)
  const worktree = () => readConsoleObjectives(db, 0)[0]?.tasks[0]?.worktreeId
  expect(worktree()).toBeNull()
  for (const [id, at, worktreeId] of [
    ['d2', '2026-01-02', 'repo::second'],
    ['d1', '2026-01-01', 'repo::first'],
    ['d3', '2026-01-03', null]
  ]) {
    db.db
      .prepare(
        'INSERT INTO dispatch_contexts (id, run_id, task_id, dispatched_at) VALUES (?, ?, ?, ?)'
      )
      .run(id, run.id, task.id, at)
    db.db
      .prepare('INSERT INTO worker_dispatches (dispatch_id, worktree_id) VALUES (?, ?)')
      .run(id, worktreeId)
  }
  expect(worktree()).toBe('repo::second')
  db.close()
})
