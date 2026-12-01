import pg from 'pg'
import type { Logger } from '../logger.js'
import { errorFields } from '../logger.js'

export type Row = Record<string, unknown>

// The query surface the app and the migration runner depend on; a PoolClient satisfies it.
export type Queryable = {
  query(text: string, values?: readonly unknown[]): Promise<{ rows: Row[]; rowCount?: number }>
}

export type Database = Queryable & {
  withTransaction<T>(work: (tx: Queryable) => Promise<T>): Promise<T>
  close(): Promise<void>
}

export const POOL_LIMITS = {
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000
} as const

export function createDatabase(connectionString: string, logger: Logger): Database {
  const pool = new pg.Pool({ connectionString, application_name: 'kairo-cloud', ...POOL_LIMITS })
  // An idle client losing its connection emits here; unhandled, it would crash the process.
  pool.on('error', (error) => logger.error('database idle client error', errorFields(error)))

  const asQueryable = (client: pg.Pool | pg.PoolClient): Queryable => ({
    async query(text, values) {
      const result = await client.query<Row>(text, values === undefined ? undefined : [...values])
      return { rows: result.rows, rowCount: result.rowCount ?? 0 }
    }
  })

  return {
    ...asQueryable(pool),
    async withTransaction(work) {
      const client = await pool.connect()
      try {
        await client.query('BEGIN')
        const value = await work(asQueryable(client))
        await client.query('COMMIT')
        client.release()
        return value
      } catch (error) {
        try {
          await client.query('ROLLBACK')
          client.release()
        } catch (rollbackError) {
          // Destroy rather than return a connection in an unknown transaction state to the pool.
          client.release(rollbackError instanceof Error ? rollbackError : true)
        }
        throw error
      }
    },
    async close() {
      await pool.end()
    }
  }
}
