import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'

/** A control write is one transaction even when a caller already opened one. */
export function withWriteTransaction<T>(db: OrchestrationDb, write: () => T): T {
  if (db.db.isTransaction) {
    return write()
  }
  db.db.exec('BEGIN IMMEDIATE')
  try {
    const result = write()
    db.db.exec('COMMIT')
    return result
  } catch (error) {
    if (db.db.isTransaction) {
      db.db.exec('ROLLBACK')
    }
    throw error
  }
}
