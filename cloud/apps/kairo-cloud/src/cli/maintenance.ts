import { ConfigError, parseDatabaseUrl } from '../config.js'
import { createDatabase } from '../db/pool.js'
import { runRetention } from '../maintenance/retention.js'

// One-shot retention sweep. No scheduler: run it from the deployment's cron/systemd timer.
async function main(): Promise<number> {
  let databaseUrl: string
  try {
    databaseUrl = parseDatabaseUrl(process.env)
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error
    process.stderr.write(`${error.message}\n`)
    return 2
  }
  const db = createDatabase(databaseUrl, {
    debug: () => {},
    info: () => {},
    warn: (message) => process.stderr.write(`${message}\n`),
    error: (message) => process.stderr.write(`${message}\n`)
  })
  try {
    const counts = await runRetention(db)
    process.stdout.write(`${JSON.stringify({ pruned: counts }, null, 2)}\n`)
    return 0
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    return 1
  } finally {
    await db.close()
  }
}

if (import.meta.main) {
  process.exitCode = await main()
}
