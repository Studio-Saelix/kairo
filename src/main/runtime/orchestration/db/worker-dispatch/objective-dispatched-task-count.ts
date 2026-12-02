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
