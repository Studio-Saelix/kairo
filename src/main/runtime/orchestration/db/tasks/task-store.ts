import { OrchestrationStore } from '../orchestration-store'
import type Database from '../../../../sqlite/sync-database'
import type { TaskStatus, TaskRow } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { buildOrchestrationTaskDisplayMetadata } from '../../../../../shared/orchestration/orchestration-task-display'
import { generateId } from '../generated-id'
import type { TaskRuntimeLineageRow } from '../run-list-page'
import { transitionLifecycleWithDb } from '../lifecycle-transition'
import { selectColumns, TASK_COLUMNS } from '../row-column-lists'
import { TASK_CREATOR_COLUMN_LIST, taskCreatorJoinSql } from '../task-creator-lineage'
import {
  countTasksByStatus,
  countTasksWithStatus,
  listTaskIdsByStatus,
  type TaskStatusCounts
} from './task-status-queries'

export type TaskCompletionGateState = 'pending' | 'passed' | 'failed'

export type TaskCompletionGate = Readonly<{
  taskId: string
  state: TaskCompletionGateState
  reason: string | null
  satisfiedAt: string | null
}>

type TaskCompletionGateRow = {
  task_id: string
  gate_state: TaskCompletionGateState
  reason: string | null
  satisfied_at: string | null
}

function exposeTaskCompletionGate(row: TaskCompletionGateRow): TaskCompletionGate {
  return {
    taskId: row.task_id,
    state: row.gate_state,
    reason: row.reason,
    satisfiedAt: row.satisfied_at
  }
}

// Explicit projections make hot task lookups and coordinator polls cacheable.
const TASK_COLUMN_LIST = selectColumns(TASK_COLUMNS)

// Hoist the explicit lineage query to reuse its statement-cache entry.
const TASK_RUNTIME_LINEAGE_SQL = `SELECT ${selectColumns(TASK_COLUMNS, 't')},
         ${TASK_CREATOR_COLUMN_LIST}
       FROM tasks t
       ${taskCreatorJoinSql('?')}
       WHERE t.id = ?`

export class TaskStore extends OrchestrationStore {
  createTask(task: {
    /** Set only for a Task placed on a paired server: one ID for it here and there, from the start's retry key. */
    id?: string
    spec: string
    taskTitle?: string
    displayName?: string
    deps?: string[]
    parentId?: string
    createdByTerminalHandle?: string
    createdByPaneKey?: string
    createdByProcessIncarnation?: string
    createdByRunGeneration?: number
    runId?: string
  }): TaskRow {
    const runId = task.runId
    if (!runId) {
      throw new Error('Run is required')
    }
    this.orchestration.runs.requireRun(runId)
    if (task.parentId) {
      const parent = this.getTask(task.parentId)
      if (!parent || parent.run_id !== runId) {
        throw new Error(`Parent task ${task.parentId} must belong to run ${runId}`)
      }
    }
    for (const depId of task.deps ?? []) {
      const dependency = this.getTask(depId)
      if (!dependency || dependency.run_id !== runId) {
        throw new Error(`Dependency task ${depId} must belong to run ${runId}`)
      }
    }
    const id = task.id ?? generateId('task')
    const depsJson = JSON.stringify(task.deps ?? [])
    const display = buildOrchestrationTaskDisplayMetadata({
      spec: task.spec,
      taskTitle: task.taskTitle,
      displayName: task.displayName
    })
    this.db
      .prepare(
        `INSERT INTO tasks (
         id, run_id, parent_id, created_by_terminal_handle, created_by_pane_key,
         created_by_process_incarnation, created_by_run_generation,
         task_title, display_name, spec, status, deps
       ) VALUES (
         ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
         CASE WHEN EXISTS (
           SELECT 1
           FROM json_each(?) requested
           LEFT JOIN tasks dependency ON dependency.id = requested.value
           WHERE dependency.id IS NULL
              OR dependency.run_id <> ?
              OR dependency.status <> 'completed'
              OR EXISTS (
                SELECT 1 FROM task_completion_gates gate
                WHERE gate.task_id = dependency.id AND gate.gate_state <> 'passed'
              )
         ) THEN 'pending' ELSE 'ready' END,
         ?
       )`
      )
      .run(
        id,
        runId,
        task.parentId ?? null,
        task.createdByTerminalHandle ?? null,
        task.createdByPaneKey ?? null,
        task.createdByProcessIncarnation ?? null,
        task.createdByRunGeneration ?? null,
        display.taskTitle || null,
        display.displayName || null,
        task.spec,
        depsJson,
        runId,
        depsJson
      )
    return this.db.prepare(`SELECT ${TASK_COLUMN_LIST} FROM tasks WHERE id = ?`).get(id) as TaskRow
  }

  // Read creator Dispatch proof with the Task; runtime still verifies current pane/process identity.
  getTask(id: string): TaskRow | undefined

  getTask(id: string, dispatchRunId: string): TaskRuntimeLineageRow | undefined

  getTask(id: string, dispatchRunId?: string): TaskRow | TaskRuntimeLineageRow | undefined {
    if (dispatchRunId === undefined) {
      return this.db.prepare(`SELECT ${TASK_COLUMN_LIST} FROM tasks WHERE id = ?`).get(id) as
        | TaskRow
        | undefined
    }
    return this.db.prepare(TASK_RUNTIME_LINEAGE_SQL).get(dispatchRunId, id) as
      | TaskRuntimeLineageRow
      | undefined
  }

  listTasks(filter?: { status?: TaskStatus; ready?: boolean; runId?: string }): TaskRow[] {
    const runWhere = filter?.runId ? 'run_id = ? AND ' : ''
    const runParams: Database.BindValue[] = filter?.runId ? [filter.runId] : []
    if (filter?.ready) {
      return this.db
        .prepare(
          `SELECT ${TASK_COLUMN_LIST} FROM tasks WHERE ${runWhere}status = 'ready' ORDER BY created_at`
        )
        .all(...runParams) as TaskRow[]
    }
    if (filter?.status) {
      return this.db
        .prepare(
          `SELECT ${TASK_COLUMN_LIST} FROM tasks WHERE ${runWhere}status = ? ORDER BY created_at`
        )
        .all(...runParams, filter.status) as TaskRow[]
    }
    if (filter?.runId) {
      return this.db
        .prepare(`SELECT ${TASK_COLUMN_LIST} FROM tasks WHERE run_id = ? ORDER BY created_at`)
        .all(filter.runId) as TaskRow[]
    }
    return this.db
      .prepare(`SELECT ${TASK_COLUMN_LIST} FROM tasks ORDER BY created_at`)
      .all() as TaskRow[]
  }

  // Use an indexed correlated lookup instead of materializing every retained Dispatch.
  listTasksWithDispatch(filter?: {
    status?: TaskStatus
    ready?: boolean
    runId?: string
  }): (TaskRow & {
    assignee_handle: string | null
    dispatch_id: string | null
  })[] {
    const whereClauses: string[] = []
    const params: Database.BindValue[] = []
    if (filter?.runId) {
      whereClauses.push('t.run_id = ?')
      params.push(filter.runId)
    }
    if (filter?.ready) {
      whereClauses.push("t.status = 'ready'")
    } else if (filter?.status) {
      whereClauses.push('t.status = ?')
      params.push(filter.status)
    }
    const where = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : ''
    const sql = `
    SELECT
      t.*,
      d.assignee_handle AS assignee_handle,
      d.id              AS dispatch_id
    FROM tasks t
    LEFT JOIN dispatch_contexts d ON d.rowid = (
      SELECT candidate.rowid
      FROM dispatch_contexts candidate
      WHERE candidate.task_id = t.id
        AND candidate.status IN ('pending', 'dispatched')
      ORDER BY candidate.rowid DESC
      LIMIT 1
    )
    ${where}
    ORDER BY t.created_at
  `
    return this.db.prepare(sql).all(...params) as (TaskRow & {
      assignee_handle: string | null
      dispatch_id: string | null
    })[]
  }

  // Promote children inside the completion transaction so ready work cannot be stranded.
  promoteReadyTasks(completedTaskId: string): void {
    return this.notifyCrewAfter('promoteReadyTasks', completedTaskId, () => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the tasks schema supplies the same TEXT id/deps columns as TaskRow.
      const candidates = this.db
        .prepare("SELECT id, deps FROM tasks WHERE status = 'pending'")
        .all() as Pick<TaskRow, 'id' | 'deps'>[]

      for (const task of candidates) {
        const deps: string[] = JSON.parse(task.deps)
        if (!deps.includes(completedTaskId)) {
          continue
        }

        const allDepsCompleted = deps.every((depId) => {
          const dep = this.getTask(depId)
          return dep?.status === 'completed' && dependencyGatePassed(this.orchestration, depId)
        })
        if (allDepsCompleted) {
          transitionLifecycleWithDb(this.db, {
            entity: 'task',
            id: task.id,
            from: 'pending',
            to: 'ready'
          })
        }
      }
    })
  }

  countTasksByStatus(): TaskStatusCounts {
    return countTasksByStatus(this.orchestration)
  }

  countTasksWithStatus(status: TaskStatus): number {
    return countTasksWithStatus(this.orchestration, status)
  }

  listTaskIdsByStatus(status: TaskStatus): string[] {
    return listTaskIdsByStatus(this.orchestration, status)
  }

  /** Replaces a Task brief before its worker starts; the Task identity and graph are untouched. */
  setTaskSpec(id: string, spec: string): TaskRow | undefined {
    this.db.prepare('UPDATE tasks SET spec = ? WHERE id = ?').run(spec, id)
    return this.getTask(id)
  }

  /** Reopens one failed or blocked Task for a retry without touching its dependency graph. */
  reopenTask(id: string, status: 'pending' | 'ready'): TaskRow | undefined {
    const task = this.getTask(id)
    if (!task) {
      return undefined
    }
    this.db
      .prepare('UPDATE tasks SET status = ?, result = NULL, completed_at = NULL WHERE id = ?')
      .run(status, id)
    return this.getTask(id)
  }

  /** Stores a verified result on a Task whose worker already reported completion. */
  recordTaskResult(id: string, result: string): TaskRow | undefined {
    if (!this.getTask(id)) {
      return undefined
    }
    this.db.prepare('UPDATE tasks SET result = ? WHERE id = ?').run(result, id)
    return this.getTask(id)
  }

  /**
   * Marks a Task as dependency-blocking until its own completion gate passes. A Task without a row
   * keeps the ordinary orchestration rule where completion alone unlocks dependents.
   */
  setTaskCompletionGate(
    taskId: string,
    state: TaskCompletionGateState,
    reason?: string
  ): TaskCompletionGate | null {
    if (!this.getTask(taskId)) {
      return null
    }
    const now = new Date().toISOString()
    this.db
      .prepare(
        `INSERT INTO task_completion_gates (task_id, gate_state, reason, satisfied_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(task_id) DO UPDATE SET
           gate_state = excluded.gate_state,
           reason = excluded.reason,
           satisfied_at = excluded.satisfied_at,
           updated_at = excluded.updated_at`
      )
      .run(taskId, state, reason ?? null, state === 'passed' ? now : null, now, now)
    return this.getTaskCompletionGate(taskId)
  }

  getTaskCompletionGate(taskId: string): TaskCompletionGate | null {
    const statement = this.db.prepare('SELECT * FROM task_completion_gates WHERE task_id = ?')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by the fixed query.
    const row = statement.get(taskId) as TaskCompletionGateRow | undefined
    return row === undefined ? null : exposeTaskCompletionGate(row)
  }

  listTaskCompletionGates(runId: string): TaskCompletionGate[] {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns rows selected by the fixed query.
    const rows = this.db
      .prepare(
        `SELECT gate.* FROM task_completion_gates gate
         JOIN tasks task ON task.id = gate.task_id
         WHERE task.run_id = ?`
      )
      .all(runId) as TaskCompletionGateRow[]
    return rows.map(exposeTaskCompletionGate)
  }
}

/** A gate row blocks only while it is not passed; Tasks outside Miotsu objectives have none. */
export function dependencyGatePassed(db: OrchestrationDb, taskId: string): boolean {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by the fixed query.
  const row = db.db
    .prepare('SELECT gate_state FROM task_completion_gates WHERE task_id = ?')
    .get(taskId) as { gate_state: string } | undefined
  return row === undefined || row.gate_state === 'passed'
}
