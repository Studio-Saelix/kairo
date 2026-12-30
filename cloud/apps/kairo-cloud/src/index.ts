import { readFileSync } from 'node:fs'
import { createAdaptorServer } from '@hono/node-server'
import {
  ConfigError,
  describeConfig,
  isLoopbackOrigin,
  parseConfig,
  type Config
} from './config.js'
import { loadSigningKeys } from './auth/signing-keys.js'
import { latestVersion, loadMigrations } from './db/migrate.js'
import { createDatabase } from './db/pool.js'
import { createLogger, errorFields } from './logger.js'
import { createIdentityRoutes, encryptionKeyFrom } from './identity/identity-service.js'
import { createConnectorRoutes } from './connector/connector-service.js'
import { createDeliveryNotifier } from './connector/connector-notifier.js'
import { ConsoleAnswers } from './actions/console-answers.js'
import { ConsoleChatRelay } from './chats/console-chat-relay.js'
import { runConnectorMaintenance } from './connector/connector-queue.js'
import { runRetention } from './maintenance/retention.js'
import { createArtifactRoutes } from './artifacts/artifact-service.js'
import { createArtifactBlobStore, sweepArtifactBlobs } from './artifacts/artifact-blob-store.js'
import { createSkillBlobStore } from './skills/skill-storage.js'
import { createSkillRoutes, sweepSkillStorage } from './skills/skill-service.js'
import { deriveSkillSecrets } from './skills/skill-signing.js'
import { createConsoleRoutes } from './console/console-service.js'
import { createGitHubWebhookRoutes } from './webhooks/github-webhook-service.js'
import { createWebhookCounters } from './webhooks/webhook-counters.js'
import { createAppBotUserIdResolver } from './github/github-app-bot.js'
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
  if (!(error instanceof ConfigError)) {
    throw error
  }
  process.stderr.write(`${error.message}\n`)
  process.exit(1)
}

const logger = createLogger(config.logLevel)
const version = readVersion()

if (config.auth.trustedProxyHops === 0 && !isLoopbackOrigin(config.publicBaseUrl)) {
  logger.warn(
    'TRUSTED_PROXY_HOPS=0 with a public origin: X-Forwarded-For is ignored and rate limits use ' +
      'the socket address; set 1 only behind exactly one trusted proxy'
  )
}

// Refuse to boot on malformed key material or a duplicate kid; a bad JWKS is worse than downtime.
let keys: ReturnType<typeof loadSigningKeys>
let encryptionKey: Buffer
try {
  const previous =
    config.session.previousSigningKey === undefined
      ? undefined
      : {
          kid: config.session.previousSigningKeyId as string,
          material: config.session.previousSigningKey,
          ...(config.session.previousSigningKeyNotAfter === undefined
            ? {}
            : { notAfter: config.session.previousSigningKeyNotAfter })
        }
  keys = loadSigningKeys(
    {
      kid: config.session.signingKeyId,
      material: config.session.signingKey,
      ...(config.session.signingKeyNotAfter === undefined
        ? {}
        : { notAfter: config.session.signingKeyNotAfter })
    },
    previous
  )
  encryptionKey = encryptionKeyFrom(config)
} catch (error) {
  if (!(error instanceof Error)) {
    throw error
  }
  process.stderr.write(`Invalid identity configuration: ${error.message}\n`)
  process.exit(1)
}

const expectedMigration = latestVersion(loadMigrations())
const db = createDatabase(config.databaseUrl, logger)
const identity = createIdentityRoutes({ db, logger, config, keys, encryptionKey })
const notifier = createDeliveryNotifier(config.databaseUrl, logger)
const shutdownSignal = new AbortController()
const consoleAnswers = new ConsoleAnswers()
const chats = new ConsoleChatRelay()
const connector = createConnectorRoutes({
  db,
  logger,
  keys,
  issuer: config.publicBaseUrl,
  notifier,
  encryptionKey,
  consoleAnswers,
  chats,
  shutdown: shutdownSignal.signal,
  // GitHub routes exist only once an App is configured; until then they stay unsupported.
  ...(config.github.appId === undefined
    ? {}
    : { github: { config: config.github, publicBaseUrl: config.publicBaseUrl } })
})
// Artifacts are optional only in configuration terms: without a public origin there is nowhere to
// serve uploader HTML that is not the identity origin, so the routes are not mounted at all.
const artifactBlobs =
  config.artifacts.publicUrl === undefined
    ? undefined
    : createArtifactBlobStore(config.artifacts.directory)
const artifacts =
  config.artifacts.publicUrl === undefined || artifactBlobs === undefined
    ? undefined
    : createArtifactRoutes({
        db,
        logger,
        keys,
        issuer: config.publicBaseUrl,
        publicUrl: config.artifacts.publicUrl,
        blobs: artifactBlobs,
        trustedProxyHops: config.auth.trustedProxyHops
      })
// The console is part of the identity origin. Blob deletion is reused when the artifact surface
// exists; without it the action still soft-deletes the row and the daily sweep removes the blobs.// Skill sharing is a kill switch: off means the router is never mounted, so every skill path is a
// plain 404 from the app's notFound handler and nothing touches the skill tables or volume.
const skillBlobs = config.skills.enabled ? createSkillBlobStore(config.skills.directory) : undefined
const skills =
  skillBlobs === undefined
    ? undefined
    : createSkillRoutes({
        db,
        logger,
        keys,
        issuer: config.publicBaseUrl,
        blobs: skillBlobs,
        quota: {
          maxPackagesPerAccount: config.skills.maxPackagesPerAccount,
          maxBytesPerAccount: config.skills.maxBytesPerAccount
        },
        secrets: deriveSkillSecrets(config.session.signingKey),
        trustedProxyHops: config.auth.trustedProxyHops
      })
void skillBlobs
  ?.prepare()
  .catch((error: unknown) => logger.warn('skill storage not prepared', errorFields(error)))
const consoleRoutes = createConsoleRoutes({
  db,
  logger,
  config,
  encryptionKey,
  expectedMigration,
  notifier,
  answers: consoleAnswers,
  chats,
  shutdown: shutdownSignal.signal,
  ...(artifactBlobs === undefined ? {} : { blobs: artifactBlobs })
})
// With two public origins configured, neither host reaches the other's surface — even when a tunnel
// forwards every Host to this process and Caddy is not in front.
const hosts =
  config.artifacts.publicUrl === undefined
    ? undefined
    : {
        identity: new URL(config.publicBaseUrl).host,
        artifacts: new URL(config.artifacts.publicUrl).host,
        trustedProxyHops: config.auth.trustedProxyHops
      }
const maintenance = setInterval(() => {
  void runConnectorMaintenance(db, logger).catch((error: unknown) =>
    logger.warn('connector maintenance failed', errorFields(error))
  )
}, 10 * 60_000)
maintenance.unref()
// The app's own daily interval prunes everything except audit rows, which the runtime role may not
// delete. Audit retention is the owner-run maintenance one-shot (Compose `maintenance` profile).
const retention = setInterval(
  () => {
    void runRetention(db)
      .then((counts) => logger.info('retention complete', counts))
      .catch((error: unknown) => logger.warn('retention failed', errorFields(error)))
    if (artifactBlobs !== undefined) {
      void sweepArtifactBlobs(db, artifactBlobs)
        .then((counts) => logger.info('artifact sweep complete', counts))
        .catch((error: unknown) => logger.warn('artifact sweep failed', errorFields(error)))
    }
    if (skillBlobs !== undefined) {
      void sweepSkillStorage(db, skillBlobs)
        .then((counts) => logger.info('skill sweep complete', counts))
        .catch((error: unknown) => logger.warn('skill sweep failed', errorFields(error)))
    }
  },
  24 * 60 * 60_000
)
retention.unref()
// Expired uploads and their quarantine files are swept hourly: the policy lives 15 minutes and a
// retained quarantine file is the only state an abandoned upload leaves behind.
const skillSweep =
  skillBlobs === undefined
    ? undefined
    : setInterval(() => {
        void sweepSkillStorage(db, skillBlobs)
          .then((counts) => logger.info('skill sweep complete', counts))
          .catch((error: unknown) => logger.warn('skill sweep failed', errorFields(error)))
      }, 60 * 60_000)
skillSweep?.unref()
// The webhook route exists only when a secret can verify it; without one GitHub has no entry point.
const webhookCounters = createWebhookCounters()
const webhooks =
  config.github.webhookSecret === undefined
    ? undefined
    : createGitHubWebhookRoutes({
        db,
        logger,
        counters: webhookCounters,
        secret: config.github.webhookSecret,
        trustedProxyHops: config.auth.trustedProxyHops,
        // Resolve the App bot id in the ingest path so a fresh deployment does not drop events.
        appBot: createAppBotUserIdResolver({ db, logger, config: config.github })
      })
const server = createAdaptorServer(
  createApp({
    version,
    db,
    expectedMigration,
    logger,
    webhookCounters,
    identity,
    connector,
    ...(webhooks ? { webhooks } : {}),
    ...(artifacts ? { artifacts } : {}),
    ...(skills ? { skills } : {}),
    console: consoleRoutes,
    ...(hosts ? { hosts } : {})
  })
)

server.on('error', (error) => {
  logger.error('server failed', errorFields(error))
  process.exit(1)
})

server.listen(config.port, () => {
  logger.info('kairo-cloud started', {
    version,
    node: process.version,
    expectedMigration,
    signingKeys: keys.all.map((key) => key.kid),
    ...describeConfig(config)
  })
})

let stopping = false
function shutdown(signal: NodeJS.Signals): void {
  if (stopping) {
    return
  }
  stopping = true
  logger.info('shutdown requested', { signal, timeoutMs: config.shutdownTimeoutMs })
  const deadline = setTimeout(() => {
    logger.error('shutdown timed out; exiting with requests still open')
    process.exit(1)
  }, config.shutdownTimeoutMs)
  deadline.unref()
  // Wake held polls first: aborting makes the collector return, and closing the notifier releases
  // the shared LISTEN client and every waiter. Only then can server.close() finish draining.
  shutdownSignal.abort()
  notifier
    .close()
    .then(
      () =>
        new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve()))
        )
    )
    .then(() => db.close())
    .then(() => {
      clearTimeout(deadline)
      clearInterval(maintenance)
      clearInterval(retention)
      if (skillSweep !== undefined) {
        clearInterval(skillSweep)
      }
      logger.info('shutdown complete')
    })
    .catch((error: unknown) => {
      logger.error('shutdown failed', errorFields(error))
      process.exitCode = 1
    })
}
process.once('SIGTERM', shutdown)
process.once('SIGINT', shutdown)
