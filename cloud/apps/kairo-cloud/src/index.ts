import { readFileSync } from 'node:fs'
import { createAdaptorServer } from '@hono/node-server'
import { ConfigError, describeConfig, parseConfig, type Config } from './config.js'
import { latestVersion, loadMigrations } from './db/migrate.js'
import { createDatabase } from './db/pool.js'
import { createLogger, errorFields } from './logger.js'
import { createApp } from './server.js'

function readVersion(): string {
  const raw: unknown = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const version = (raw as { version?: unknown }).version
  return typeof version === 'string' ? version : 'unknown'
}

let config: Config
try {
  config = parseConfig(process.env)
} catch (error) {
  if (!(error instanceof ConfigError)) throw error
  process.stderr.write(`${error.message}\n`)
  process.exit(1)
}

const logger = createLogger(config.logLevel)
const version = readVersion()
const expectedMigration = latestVersion(loadMigrations())
const db = createDatabase(config.databaseUrl, logger)
const server = createAdaptorServer(createApp({ version, db, expectedMigration, logger }))

server.on('error', (error) => {
  logger.error('server failed', errorFields(error))
  process.exit(1)
})

server.listen(config.port, () => {
  logger.info('kairo-cloud started', {
    version,
    node: process.version,
    expectedMigration,
    ...describeConfig(config)
  })
})

let stopping = false
function shutdown(signal: NodeJS.Signals): void {
  if (stopping) return
  stopping = true
  logger.info('shutdown requested', { signal, timeoutMs: config.shutdownTimeoutMs })
  const deadline = setTimeout(() => {
    logger.error('shutdown timed out; exiting with requests still open')
    process.exit(1)
  }, config.shutdownTimeoutMs)
  deadline.unref()
  // close() stops accepting, drops idle keep-alive sockets and resolves once in-flight requests end.
  new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve()))
  )
    .then(() => db.close())
    .then(() => {
      clearTimeout(deadline)
      logger.info('shutdown complete')
    })
    .catch((error: unknown) => {
      logger.error('shutdown failed', errorFields(error))
      process.exitCode = 1
    })
}
process.once('SIGTERM', shutdown)
process.once('SIGINT', shutdown)
