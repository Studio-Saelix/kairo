import type { OrchestrationDb } from '../orchestration-db'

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

/**
 * Marks a Task as dependency-blocking until its own completion gate passes. A Task without a row
 * keeps the ordinary orchestration rule where completion alone unlocks dependents.
 */
export function setTaskCompletionGate(
  this: OrchestrationDb,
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

export function getTaskCompletionGate(
  this: OrchestrationDb,
  taskId: string
): TaskCompletionGate | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the row selected by the fixed query.
  const row = this.db
    .prepare('SELECT * FROM task_completion_gates WHERE task_id = ?')
    .get(taskId) as TaskCompletionGateRow | undefined
  return row === undefined ? null : exposeTaskCompletionGate(row)
}

export function listTaskCompletionGates(
  this: OrchestrationDb,
  runId: string
): TaskCompletionGate[] {
  const statement = this.db.prepare(
    `SELECT gate.* FROM task_completion_gates gate
     JOIN tasks task ON task.id = gate.task_id
     WHERE task.run_id = ?`
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the gate rows selected by the fixed query.
  const rows = statement.all(runId) as TaskCompletionGateRow[]
  return rows.map(exposeTaskCompletionGate)
}

function exposeTaskCompletionGate(row: TaskCompletionGateRow): TaskCompletionGate {
  return {
    taskId: row.task_id,
    state: row.gate_state,
    reason: row.reason,
    satisfiedAt: row.satisfied_at
  }
}

export type TaskCompletionGateMethods = {
  setTaskCompletionGate: typeof setTaskCompletionGate
  getTaskCompletionGate: typeof getTaskCompletionGate
  listTaskCompletionGates: typeof listTaskCompletionGates
}

export function attachTaskCompletionGates(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    setTaskCompletionGate,
    getTaskCompletionGate,
    listTaskCompletionGates
  })
}
