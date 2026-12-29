import { spawn, type ChildProcess } from 'node:child_process'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  CONNECTOR_AUDIENCE,
  CONNECTOR_PURPOSE,
  loadSigningKeys,
  signJwt
} from './auth/signing-keys.js'
import { loadMigrations, migrate } from './db/migrate.js'
import { createDatabase, type Database } from './db/pool.js'
import { createLogger } from './logger.js'

const databaseUrl = process.env.TEST_DATABASE_URL
const appDir = fileURLToPath(new URL('..', import.meta.url))
const requireFromApp = createRequire(new URL('../package.json', import.meta.url))
const logger = createLogger('error', () => {})

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (typeof address === 'string' || address === null) {
        server.close()
        reject(new Error('no port'))
        return
      }
      const { port } = address
      server.close(() => resolve(port))
    })
  })
}

function p256(): string {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  return privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
}

async function waitForExit(child: ChildProcess, timeoutMs: number): Promise<number | null> {
  if (child.exitCode !== null) {
    return child.exitCode
  }
  const exited = Promise.race([
    once(child, 'exit').then(([code]) => code as number | null),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs))
  ])
  return await exited
}

describe.skipIf(!databaseUrl)('shutdown with a held poll', () => {
  const schema = `kairo_shutdown_test_${randomBytes(6).toString('hex')}`
  const signingMaterial = p256()
  let admin: Database
  let db: Database
  let accountId: string
  let child: ChildProcess | null = null

  beforeAll(async () => {
    const url = new URL(databaseUrl as string)
    admin = createDatabase(url.href, logger)
    await admin.query(`CREATE SCHEMA ${schema}`)
    url.searchParams.set('options', `-c search_path=${schema},public`)
    db = createDatabase(url.href, logger)
    await migrate(db, loadMigrations())
    const inserted = await db.query(
      `INSERT INTO accounts (email, password_hash, totp_secret)
       VALUES ('shutdown@example.test', 'x', '\\x00') RETURNING id`
    )
    accountId = String(inserted.rows[0]?.id)
    await db.query(`INSERT INTO machines (account_id, machine_id) VALUES ($1, 'm-a')`, [accountId])
    await db.query(
      `INSERT INTO connector_hosts (account_id, machine_id, hello_rev, hello_received_at, hello)
       VALUES ($1, 'm-a', 1, now(), $2::jsonb)`,
      [accountId, JSON.stringify({ v: 1, contract: 1, features: [], sources: [], bots: [] })]
    )
  }, 60_000)

  afterAll(async () => {
    if (child !== null && child.exitCode === null) {
      child.kill('SIGKILL')
    }
    await db?.close()
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await admin?.close()
  })

  it('wakes a held poll and exits 0 on SIGTERM', async () => {
    const port = await freePort()
    const baseUrl = `http://127.0.0.1:${port}`
    const env = {
      ...process.env,
      PORT: String(port),
      PUBLIC_BASE_URL: baseUrl,
      DATABASE_URL: await (async () => {
        const url = new URL(databaseUrl as string)
        url.searchParams.set('options', `-c search_path=${schema},public`)
        return url.href
      })(),
      SESSION_SIGNING_KEY: signingMaterial,
      SESSION_SIGNING_KEY_ID: 'shutdown-test',
      TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
      LOG_LEVEL: 'error',
      SHUTDOWN_TIMEOUT_MS: '75000'
    }
    child = spawn(process.execPath, [requireFromApp.resolve('tsx/cli'), 'src/index.ts'], {
      cwd: appDir,
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let output = ''
    child.stdout?.on('data', (chunk) => (output += chunk))
    child.stderr?.on('data', (chunk) => (output += chunk))

    const deadline = Date.now() + 30_000
    for (;;) {
      if (child.exitCode !== null) {
        throw new Error(`app exited early:\n${output}`)
      }
      try {
        const response = await fetch(`${baseUrl}/readyz`)
        if (response.status === 200) {
          break
        }
      } catch {
        // Not listening yet.
      }
      if (Date.now() > deadline) {
        throw new Error(`app not ready:\n${output}`)
      }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }

    const keys = loadSigningKeys(
      { kid: 'shutdown-test', material: signingMaterial },
      undefined,
      Date.now()
    )
    const { token } = await signJwt(keys, {
      audience: CONNECTOR_AUDIENCE,
      purpose: CONNECTOR_PURPOSE,
      subject: accountId,
      issuer: baseUrl,
      expiresInSeconds: 300,
      extraClaims: { mid: 'm-a' }
    })

    const held = fetch(`${baseUrl}/v1/connector/poll`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ v: 1, helloRev: 1, holdMs: 50_000 })
    })
    await new Promise((resolve) => setTimeout(resolve, 500))
    child.kill('SIGTERM')

    const response = await held
    expect(response.status).toBe(200)
    const exit = await waitForExit(child, 10_000)
    expect(exit, `app did not exit cleanly:\n${output}`).toBe(0)
  }, 45_000)
})
