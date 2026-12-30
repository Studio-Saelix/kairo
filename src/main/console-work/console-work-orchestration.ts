// What the console shows of orchestration's own records, read without their prompts and results.
import { buildOrchestrationTaskDisplayMetadata } from '../../shared/orchestration/orchestration-task-display'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { botItemPrRefOfUrl } from '../../shared/bots/bot-items'
import { exposeUtcTimestamp } from '../runtime/orchestration/db/utc-timestamp'
import { integer, text } from '../bots/bot-work-rows'
import type { SqliteRow } from '../sqlite/sqlite-statement'
import type { MiotsuIssueRef } from './console-work-miotsu-issues'

const OBJECTIVES_MAX = 50
// How a Miotsu objective names its issue in a Task's brief (miotsu-objective-task-graph.ts).
const ISSUE_KEY = /^Identifier: ([A-Za-z][\w.]*-\d+)$/m

export type ConsoleObjectiveRow = {
  runId: string
  objectiveId: string
  principalId: string
  title: string
  status: string
  isPaused: boolean
  createdAt: number
  changedAt: number
}

export type ConsoleObjectiveTaskRow = {
  id: string
  /** Null when it would only repeat the first line of the prompt. */
  title: string | null
  issueKey: string | null
  /** Its issue in Miotsu, by the connection the objective came through. */
  issueRef: MiotsuIssueRef | null
  /** The pull requests Kairo saw this step open. */
  pullRequests: { ref: string; url: string }[]
  status: string
  /** Null for a Task that nothing checks. */
  gate: string | null
  deps: string[]
  createdAt: number
  startedAt: number | null
  completedAt: number | null
}

function time(value: unknown): number | null {
  const at = typeof value === 'string' ? Date.parse(exposeUtcTimestamp(value) ?? '') : Number.NaN
  return Number.isNaN(at) ? null : at
}

/** Miotsu objectives this computer runs, or finished after `closedAfter`, at their newest revision. */
export function readConsoleObjectives(
  db: OrchestrationDb,
  closedAfter: number
): { objective: ConsoleObjectiveRow; tasks: ConsoleObjectiveTaskRow[] }[] {
  const rows = db.db
    .prepare(
      `SELECT r.installation_id, r.api_origin, r.account, r.run_id, r.objective_id,
              r.principal_id, r.objective_status, r.created_at, r.updated_at,
              runs.objective AS title, c.paused, c.completed_at
         FROM miotsu_objective_runs r
         JOIN runs ON runs.id = r.run_id
         LEFT JOIN miotsu_objective_execution_controls c
           ON c.installation_id = r.installation_id AND c.api_origin = r.api_origin
          AND c.account = r.account AND c.objective_id = r.objective_id AND c.revision = r.revision
        WHERE (r.connection_state <> 'retired' OR r.updated_at >= ?)
          AND NOT EXISTS (
            SELECT 1 FROM miotsu_objective_runs newer
             WHERE newer.installation_id = r.installation_id AND newer.api_origin = r.api_origin
               AND newer.account = r.account AND newer.objective_id = r.objective_id
               AND newer.revision > r.revision)
        ORDER BY r.updated_at DESC LIMIT ?`
    )
    .all(new Date(closedAfter).toISOString(), OBJECTIVES_MAX)
  const tasksOf = db.db.prepare(
    `SELECT t.id, t.spec, t.task_title, t.status, t.deps, t.created_at, t.completed_at,
            g.gate_state, b.issue_id,
            CASE WHEN json_valid(e.payload)
                 THEN json_extract(e.payload, '$.implementation.prRefs') END AS pull_requests,
            (SELECT MAX(d.dispatched_at) FROM dispatch_contexts d WHERE d.task_id = t.id) AS started_at
       FROM tasks t
       LEFT JOIN task_completion_gates g ON g.task_id = t.id
       LEFT JOIN miotsu_objective_issue_bindings b ON b.task_id = t.id
       LEFT JOIN miotsu_objective_issue_evidence e ON e.task_id = t.id
      WHERE t.run_id = ? ORDER BY t.created_at, t.id`
  )
  return rows.map((row) => {
    const createdAt = time(row.created_at) ?? 0
    return {
      objective: {
        runId: text(row, 'run_id'),
        objectiveId: text(row, 'objective_id'),
        principalId: text(row, 'principal_id'),
        title: text(row, 'title'),
        status: text(row, 'objective_status'),
        isPaused: integer(row, 'paused') === 1,
        createdAt,
        changedAt: time(row.completed_at) ?? time(row.updated_at) ?? createdAt
      },
      tasks: tasksOf.all(text(row, 'run_id')).map((task) => ({
        id: text(task, 'id'),
        title: ownTitle(task),
        issueKey: ISSUE_KEY.exec(text(task, 'spec'))?.[1] ?? null,
        issueRef: issueRefOf(row, integer(task, 'issue_id')),
        pullRequests: pullRequestLinks(task.pull_requests),
        status: text(task, 'status'),
        gate: task.gate_state === null ? null : text(task, 'gate_state'),
        deps: dependencies(task.deps),
        createdAt: time(task.created_at) ?? createdAt,
        startedAt: time(task.started_at),
        completedAt: time(task.completed_at)
      }))
    }
  })
}

function issueRefOf(objective: SqliteRow, issueId: number | null): MiotsuIssueRef | null {
  return issueId === null
    ? null
    : {
        installationId: text(objective, 'installation_id'),
        apiOrigin: text(objective, 'api_origin'),
        account: text(objective, 'account'),
        issue: String(issueId)
      }
}

function list(stored: unknown): unknown[] {
  try {
    const parsed: unknown = typeof stored === 'string' ? JSON.parse(stored) : []
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function dependencies(stored: unknown): string[] {
  return list(stored).filter((id): id is string => typeof id === 'string')
}

function pullRequestLinks(stored: unknown): { ref: string; url: string }[] {
  return list(stored).flatMap((entry) => {
    const url =
      typeof entry === 'object' && entry !== null && 'url' in entry && typeof entry.url === 'string'
        ? entry.url
        : ''
    const ref = botItemPrRefOfUrl(url)
    return ref ? [{ ref, url }] : []
  })
}

/** A Task no one titled is stored under its prompt's first line, which must stay on this computer. */
function ownTitle(row: SqliteRow): string | null {
  const title = text(row, 'task_title')
  const fromPrompt = buildOrchestrationTaskDisplayMetadata({ spec: text(row, 'spec') }).taskTitle
  return title && title !== fromPrompt ? title : null
}

/** The workspace a step's newest worker got. */
export function readConsoleTaskWorktree(db: OrchestrationDb, taskId: string): string | null {
  const row = db.db
    .prepare(
      `SELECT w.worktree_id
         FROM dispatch_contexts d
         JOIN worker_dispatches w ON w.dispatch_id = d.id
        WHERE d.task_id = ? AND w.worktree_id IS NOT NULL
        ORDER BY d.dispatched_at DESC LIMIT 1`
    )
    .get(taskId)
  return typeof row?.worktree_id === 'string' ? row.worktree_id : null
}

export function readConsoleDispatch(
  db: OrchestrationDb,
  dispatchId: string
): { title: string | null; worktreeId: string | null } | null {
  const row = db.db
    .prepare(
      `SELECT t.spec, t.task_title, w.worktree_id
         FROM dispatch_contexts d
         JOIN tasks t ON t.id = d.task_id
         LEFT JOIN worker_dispatches w ON w.dispatch_id = d.id
        WHERE d.id = ?`
    )
    .get(dispatchId)
  if (!row) {
    return null
  }
  return {
    title: ownTitle(row),
    worktreeId: typeof row.worktree_id === 'string' ? row.worktree_id : null
  }
}
