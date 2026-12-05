import { OrchestrationError } from '../../orchestration-error'

/** Counts the run's Tasks a worker already occupies; read inside the dispatch transaction. */
export function dispatchedTaskCount(
  db: { prepare(sql: string): { get(...params: unknown[]): unknown } },
  runId: string
): number {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the fixed count column.
  const row = db
    .prepare(`SELECT COUNT(*) AS count FROM tasks WHERE run_id = ? AND status = 'dispatched'`)
    .get(runId) as { count: number } | undefined
  return row?.count ?? 0
}

/** Refuses a start that would exceed the objective Task slot limit for the run. */
export function assertObjectiveSlotAvailable(
  db: { prepare(sql: string): { get(...params: unknown[]): unknown } },
  task: { id: string; run_id: string },
  limit: number | undefined
): void {
  if (limit === undefined || dispatchedTaskCount(db, task.run_id) < limit) {
    return
  }
  throw new OrchestrationError(
    'task_not_startable',
    `Run ${task.run_id} already has ${limit} dispatched objective Tasks.`,
    { taskId: task.id, effectsApplied: false }
  )
}
