#!/usr/bin/env node
// Protocol end-to-end harness: a clean database, the real kairo-cloud process, a real desktop
// sign-in, a real connector token, a signed GitHub webhook, and a settled trigger delivery.
//
//   node scripts/e2e-protocol.mjs
//
// PostgreSQL: the harness creates a temporary database on KAIRO_E2E_PG_URL when it is set, and
// otherwise starts a throwaway postgres container with Docker. Nothing leaves 127.0.0.1: the
// GitHub OAuth/API surface is a local fake.
//
// KAIRO_E2E_KEEP=1 keeps the database and container and prints how to reach them.
// --break=signature|ack deliberately corrupts one step to prove the harness fails.
import { spawn, spawnSync } from 'node:child_process'
import {
  createHash,
  createHmac,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  sign
} from 'node:crypto'
import { once } from 'node:events'
import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import pg from 'pg'

const appDir = resolve(import.meta.dirname, '..')
const cloudRoot = resolve(appDir, '..', '..')
const repoRoot = resolve(appDir, '..', '..', '..')
const requireFromApp = createRequire(join(appDir, 'package.json'))
let tsxCli
try {
  tsxCli = requireFromApp.resolve('tsx/cli')
} catch {
  tsxCli = null
}

const KEEP = process.env.KAIRO_E2E_KEEP === '1' || process.argv.includes('--keep')
const BREAK = process.argv
  .find((argument) => argument.startsWith('--break='))
  ?.slice('--break='.length)

const STEPS = [
  'clean database + migrations',
  'boot app (readyz)',
  'operator account (CLI, stdin)',
  'sign-in page (CSRF + user code)',
  'session exchange',
  'session refresh keeps cloud.userId',
  'connector token (Ed25519 proof)',
  'GitHub App connect (local fake)',
  'hello (bot + trigger rule)',
  'signed webhook',
  'poll delivery (contract + client mirror)',
  'isolation (second machine)',
  'recovery (restart + re-offer)',
  'ack done',
  'second poll is empty',
  'duplicate webhook is not a delivery',
  'settles exactly once'
]

const results = new Map()
let failure = null
let app = null
let appEnv = null
let appLog = ''
let baseUrl = null
let fake = null
let dbClient = null
let disposable = null
let dockerName = null
let mirrorTempFile = null

const sleep = delay
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function assert(condition, message) {
  if (!condition) {
    throw new Error(message)
  }
}

async function step(name, work) {
  if (failure !== null) {
    return
  }
  const started = Date.now()
  try {
    const evidence = await work()
    results.set(name, {
      status: 'PASS',
      evidence: evidence === undefined ? '' : String(evidence),
      ms: Date.now() - started
    })
    process.stdout.write(`PASS  ${name}\n`)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    results.set(name, { status: 'FAIL', evidence: message, ms: Date.now() - started })
    failure = error instanceof Error ? error : new Error(message)
    process.stdout.write(`FAIL  ${name}: ${message}\n`)
  }
}

function parseWith(schema, value, label) {
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ')
    throw new Error(`${label}: contract schema rejected the shape (${issues})`)
  }
  return parsed.data
}

function decodeEntities(value) {
  return value
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
}

function hiddenFields(html) {
  const fields = new URLSearchParams()
  for (const match of html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)) {
    fields.set(decodeEntities(match[1]), decodeEntities(match[2]))
  }
  return fields
}

function base32Encode(bytes) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let value = 0
  let bits = 0
  let output = ''
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      output += alphabet[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) {
    output += alphabet[(value << (5 - bits)) & 31]
  }
  return output
}

function totp(secretText, epochMs = Date.now()) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = 0
  let value = 0
  const bytes = []
  for (const character of secretText.replaceAll('=', '').replaceAll(' ', '').toUpperCase()) {
    const index = alphabet.indexOf(character)
    if (index === -1) {
      throw new Error('invalid base32 TOTP secret')
    }
    value = (value << 5) | index
    bits += 5
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  const counter = Math.floor(epochMs / 1000 / 30)
  const message = Buffer.alloc(8)
  message.writeBigUInt64BE(BigInt(counter))
  const digest = createHmac('sha1', Buffer.from(bytes)).update(message).digest()
  const offset = digest.at(-1) & 0x0f
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff)
  return String(binary % 1_000_000).padStart(6, '0')
}

function decodeJwt(token) {
  const parts = token.split('.')
  assert(parts.length === 3, 'connector token is not a three-part JWT')
  return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
}

function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => resolvePort(address.port))
    })
  })
}

function runCommand(command, args, options = {}) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: process.platform === 'win32'
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => {
      stdout += chunk
      if (stdout.length > 64_000) {
        stdout = stdout.slice(-64_000)
      }
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
      if (stderr.length > 64_000) {
        stderr = stderr.slice(-64_000)
      }
    })
    child.on('error', reject)
    child.on('close', (code) => resolveRun({ code, stdout, stderr }))
    child.stdin.end(options.input ?? '')
  })
}

async function waitForPostgres(connectionString, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  let lastError = null
  for (;;) {
    const client = new pg.Client({ connectionString, connectionTimeoutMillis: 1_000 })
    try {
      await client.connect()
      await client.query('SELECT 1')
      await client.end()
      return
    } catch (error) {
      lastError = error
      await client.end().catch(() => {})
      if (Date.now() > deadline) {
        throw new Error(
          `PostgreSQL did not become ready at ${connectionString.replace(/:[^:@/]+@/, ':***@')}: ` +
            `${lastError instanceof Error ? lastError.message : String(lastError)}`
        )
      }
      await sleep(200)
    }
  }
}

function startDockerPostgres() {
  if (spawnSync('docker', ['--version'], { stdio: 'ignore' }).status !== 0) {
    throw new Error(
      'Docker is not available; set KAIRO_E2E_PG_URL to a PostgreSQL admin URL, or install Docker'
    )
  }
  const image = ['postgres:17.12-alpine', 'postgres:17-alpine', 'postgres:16-alpine'].find(
    (candidate) =>
      spawnSync('docker', ['image', 'inspect', candidate], { stdio: 'ignore' }).status === 0
  )
  if (image === undefined) {
    throw new Error(
      'no local postgres image; pull one (e.g. docker pull postgres:17-alpine) or set KAIRO_E2E_PG_URL'
    )
  }
  const name = `kairo-e2e-pg-${randomBytes(3).toString('hex')}`
  const password = randomBytes(18).toString('base64url')
  const started = spawnSync(
    'docker',
    [
      'run',
      '-d',
      '--rm',
      '--name',
      name,
      '-e',
      'POSTGRES_USER=kairo',
      '-e',
      `POSTGRES_PASSWORD=${password}`,
      '-e',
      'POSTGRES_DB=postgres',
      '-p',
      '127.0.0.1::5432',
      image
    ],
    { encoding: 'utf8' }
  )
  if (started.status !== 0) {
    throw new Error(`docker run failed: ${started.stderr.trim() || started.stdout.trim()}`)
  }
  const mapped = spawnSync('docker', ['port', name, '5432/tcp'], { encoding: 'utf8' })
  const port = Number(mapped.stdout.trim().split('\n')[0]?.split(':').pop())
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(`docker did not publish a PostgreSQL port: ${mapped.stdout.trim()}`)
  }
  const url = `postgres://kairo:${encodeURIComponent(password)}@127.0.0.1:${port}/postgres`
  return { name, url }
}

async function createDisposableDatabase() {
  let adminUrl = process.env.KAIRO_E2E_PG_URL
  if (!adminUrl) {
    const container = startDockerPostgres()
    dockerName = container.name
    adminUrl = container.url
    await waitForPostgres(adminUrl, 45_000)
  }
  const name = `kairo_e2e_${randomBytes(4).toString('hex')}`
  const admin = new pg.Client({ connectionString: adminUrl })
  try {
    await admin.connect()
    await admin.query(`CREATE DATABASE "${name}"`)
  } finally {
    await admin.end().catch(() => {})
  }
  const url = new URL(adminUrl)
  url.pathname = `/${name}`
  return { name, adminUrl, url: url.toString() }
}

async function dropDisposableDatabase() {
  if (disposable === null) {
    return
  }
  const admin = new pg.Client({ connectionString: disposable.adminUrl })
  try {
    await admin.connect()
    await admin.query(`DROP DATABASE IF EXISTS "${disposable.name}" WITH (FORCE)`)
  } catch (error) {
    process.stderr.write(
      `warning: could not drop ${disposable.name}: ${error instanceof Error ? error.message : error}\n`
    )
  } finally {
    await admin.end().catch(() => {})
  }
}

function ensureContractBuilt() {
  const contractDist = join(
    appDir,
    'node_modules',
    '@orca-cloud',
    'connector-contract',
    'dist',
    'index.js'
  )
  if (existsSync(contractDist)) {
    return null
  }
  const built = spawnSync('pnpm', ['--filter', '@orca-cloud/connector-contract...', 'build'], {
    cwd: cloudRoot,
    encoding: 'utf8',
    shell: process.platform === 'win32'
  })
  if (built.status !== 0) {
    throw new Error(
      `could not build @orca-cloud/connector-contract:\n${built.stderr || built.stdout}`
    )
  }
  return 'contract package built'
}

async function startFakeGitHub(config) {
  const server = createHttpServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    const path = decodeURIComponent(url.pathname)
    const json = (status, body) => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(body))
    }
    if (request.method === 'GET' && path === '/login/oauth/authorize') {
      const redirectUri = url.searchParams.get('redirect_uri')
      const state = url.searchParams.get('state')
      if (!redirectUri || !state) {
        return json(400, { error: 'missing redirect_uri or state' })
      }
      const target = new URL(redirectUri)
      target.searchParams.set('code', 'e2e-github-code')
      target.searchParams.set('state', state)
      response.writeHead(302, { location: target.toString() })
      response.end()
      return
    }
    if (request.method === 'POST' && path === '/login/oauth/access_token') {
      request.resume()
      return json(200, { access_token: 'gho_e2e_token', token_type: 'bearer', scope: '' })
    }
    if (request.method === 'GET' && path === '/user') {
      return json(200, {
        id: Number(config.ownerId),
        login: config.ownerLogin,
        name: 'E2E Owner',
        email: 'owner@example.test'
      })
    }
    if (request.method === 'GET' && path === '/user/installations') {
      return json(200, {
        total_count: 1,
        installations: [
          {
            id: config.installationId,
            account: { login: config.ownerLogin, type: 'User' },
            repository_selection: 'selected'
          }
        ]
      })
    }
    if (request.method === 'GET' && path === `/users/${config.appSlug}[bot]`) {
      return json(200, { id: config.appBotId, login: `${config.appSlug}[bot]` })
    }
    return json(404, { error: 'not_found' })
  })
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
  const address = server.address()
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolveClose) => server.close(resolveClose))
  }
}

async function startApp(env) {
  const child = spawn(process.execPath, [tsxCli, 'src/index.ts'], {
    cwd: appDir,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let output = ''
  const capture = (chunk) => {
    output += chunk
    if (output.length > 32_000) {
      output = output.slice(-32_000)
    }
    appLog += chunk
    if (appLog.length > 32_000) {
      appLog = appLog.slice(-32_000)
    }
  }
  child.stdout.on('data', capture)
  child.stderr.on('data', capture)
  const deadline = Date.now() + 30_000
  for (;;) {
    if (child.exitCode !== null) {
      throw new Error(`app exited during boot (code ${child.exitCode}):\n${output}`)
    }
    try {
      const response = await fetch(`${baseUrl}/readyz`)
      if (response.status === 200) {
        const body = await response.json()
        if (body.ready === true) {
          return { child, output: () => output }
        }
      }
    } catch {
      // Not listening yet.
    }
    if (Date.now() > deadline) {
      child.kill('SIGKILL')
      throw new Error(`app did not become ready within 30s:\n${output}`)
    }
    await sleep(100)
  }
}

async function waitForExit(child, timeoutMs) {
  if (child.exitCode !== null) {
    return true
  }
  return Promise.race([
    once(child, 'exit')
      .then(() => true)
      .catch(() => true),
    sleep(timeoutMs).then(() => false)
  ])
}

async function stopApp(target) {
  if (target === null) {
    return
  }
  const { child } = target
  if (child.exitCode !== null) {
    return
  }
  child.kill('SIGTERM')
  if (await waitForExit(child, 10_000)) {
    return
  }
  child.kill('SIGKILL')
  await waitForExit(child, 2_000)
}

async function requestJson(path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method ?? 'GET',
    headers: {
      ...(options.token === undefined ? {} : { authorization: `Bearer ${options.token}` }),
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...options.headers
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    redirect: options.redirect ?? 'manual'
  })
  const text = await response.text()
  let json
  try {
    json = text.length === 0 ? undefined : JSON.parse(text)
  } catch {
    json = undefined
  }
  return { response, status: response.status, text, json, headers: response.headers }
}

function expectStatus(result, expected, label) {
  assert(
    result.status === expected,
    `${label}: expected HTTP ${expected}, got ${result.status} ${result.text.slice(0, 400)}`
  )
}

// The mirror lives outside the cloud workspace. tsx runs it, and a resolve hook points its bare
// `zod` import at the cloud app's copy, so a root install is not needed.
async function assertClientMirror(delivery) {
  const mirror = join(repoRoot, 'src', 'shared', 'connectors', 'connector-cloud-schemas.ts')
  if (!existsSync(mirror)) {
    throw new Error(`client mirror not found at ${mirror}`)
  }
  const zodEntry = requireFromApp.resolve('zod')
  const scratch = existsSync('/tmp/opencode') ? '/tmp/opencode' : tmpdir()
  const temp = join(
    scratch,
    `kairo-e2e-mirror-${process.pid}-${randomBytes(4).toString('hex')}.mjs`
  )
  mirrorTempFile = temp
  writeFileSync(
    temp,
    [
      "import { registerHooks } from 'node:module'",
      "import { pathToFileURL } from 'node:url'",
      'const zodEntry = process.env.KAIRO_E2E_ZOD_ENTRY',
      'registerHooks({',
      '  resolve(specifier, context, nextResolve) {',
      "    if (specifier === 'zod') return { url: pathToFileURL(zodEntry).href, shortCircuit: true }",
      '    return nextResolve(specifier, context)',
      '  }',
      '})',
      'const { ConnectorDelivery } = await import(pathToFileURL(process.env.KAIRO_E2E_MIRROR_ENTRY).href)',
      "let input = ''",
      'for await (const chunk of process.stdin) input += chunk',
      'const parsed = ConnectorDelivery.safeParse(JSON.parse(input))',
      'if (!parsed.success) {',
      '  console.error(JSON.stringify(parsed.error.issues))',
      '  process.exit(1)',
      '}',
      "console.log('ok')"
    ].join('\n')
  )
  const checked = await runCommand(process.execPath, [tsxCli, temp], {
    cwd: appDir,
    env: {
      KAIRO_E2E_ZOD_ENTRY: zodEntry,
      KAIRO_E2E_MIRROR_ENTRY: mirror
    },
    input: JSON.stringify(delivery)
  })
  rmSync(temp, { force: true })
  mirrorTempFile = null
  if (checked.code !== 0) {
    throw new Error(`client mirror rejected the delivery: ${checked.stderr.trim()}`)
  }
}

async function query(sql, values = []) {
  const result = await dbClient.query(sql, values)
  return result.rows
}

async function cleanup() {
  await stopApp(app)
  app = null
  if (fake !== null) {
    await fake.close().catch(() => {})
  }
  fake = null
  if (dbClient !== null) {
    await dbClient.end().catch(() => {})
  }
  dbClient = null
  if (mirrorTempFile !== null) {
    rmSync(mirrorTempFile, { force: true })
  }
  mirrorTempFile = null
  if (KEEP) {
    if (disposable !== null) {
      process.stdout.write(`\nkept database: ${disposable.url}\n`)
    }
    if (dockerName !== null) {
      process.stdout.write(`kept container: ${dockerName} (docker rm -f ${dockerName})\n`)
    }
    return
  }
  await dropDisposableDatabase()
  if (dockerName !== null) {
    spawnSync('docker', ['rm', '-f', dockerName], { stdio: 'ignore' })
    dockerName = null
  }
}

function printTable() {
  const width = Math.max(...STEPS.map((name) => name.length))
  process.stdout.write('\nProtocol end-to-end harness\n')
  process.stdout.write(`${'-'.repeat(width + 18)}\n`)
  for (const name of STEPS) {
    const result = results.get(name) ?? {
      status: 'FAIL',
      evidence: 'not run: an earlier step failed'
    }
    const evidence = result.evidence.replaceAll(/\s+/g, ' ').slice(0, 240)
    process.stdout.write(`${result.status.padEnd(5)} ${name.padEnd(width)} ${evidence}\n`)
  }
}

async function main() {
  if (BREAK !== undefined && !['signature', 'ack'].includes(BREAK)) {
    throw new Error(`unknown --break=${BREAK}; use signature or ack`)
  }
  if (tsxCli === null || !existsSync(tsxCli)) {
    throw new Error('tsx is not installed; run pnpm install in cloud/')
  }
  const preflight = ensureContractBuilt()
  if (preflight !== null) {
    process.stdout.write(`${preflight}\n`)
  }

  const contract = await import('@orca-cloud/connector-contract')
  const {
    CONNECTOR_LIMITS,
    ConnectorAcksRequestSchema,
    ConnectorConnectRedeemRequestSchema,
    ConnectorConnectRedeemSchema,
    ConnectorConnectStartRequestSchema,
    ConnectorConnectStartSchema,
    ConnectorDeliverySchema,
    ConnectorGitHubStateSchema,
    ConnectorHelloRequestSchema,
    ConnectorHelloResponseSchema,
    ConnectorPollRequestSchema,
    ConnectorPollResponseSchema
  } = contract

  const email = 'e2e-owner@example.test'
  const password = randomBytes(24).toString('base64url')
  const totpSecret = base32Encode(randomBytes(20))
  const ownerId = '5001'
  const ownerLogin = 'saelix-owner'
  const repoName = 'kairo-e2e'
  const repoFullName = `${ownerLogin}/${repoName}`
  const installationId = 424242
  const appBotId = 9990001
  const appSlug = 'kairo-connect'
  const webhookSecret = randomBytes(32).toString('base64url')
  const sessionSigningKey = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    .privateKey.export({ format: 'der', type: 'pkcs8' })
    .toString('base64')
  const encryptionKey = randomBytes(32).toString('base64')

  const codeVerifier = randomBytes(32).toString('base64url')
  const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url')
  const nonce = randomBytes(32).toString('base64url')
  const state = randomBytes(32).toString('base64url')
  const localProfileId = 'e2e-protocol-profile'
  const callbackPort = await getFreePort()
  const redirectUri = `http://127.0.0.1:${callbackPort}/auth/callback`
  const appPort = await getFreePort()
  baseUrl = `http://127.0.0.1:${appPort}`

  const pr = {
    id: 7001001,
    number: 42,
    headRef: 'feat/e2e-protocol',
    headSha: randomBytes(20).toString('hex'),
    repoId: 9001001,
    title: 'E2E: prove the protocol end to end'
  }
  const createdAt = new Date(Date.now() - 2_000).toISOString()

  let userId
  let refreshedAccessToken
  let authorizationCode
  let refreshToken
  let connectorToken
  let machineId
  let helloRev
  let delivery
  let deliveryId
  let helloRev2
  let machine2Id
  let token2
  let webhookRaw

  try {
    await step(STEPS[0], async () => {
      disposable = await createDisposableDatabase()
      const migrated = await runCommand(process.execPath, [tsxCli, 'src/db/migrate.ts'], {
        cwd: appDir,
        env: { DATABASE_URL: disposable.url, LOG_LEVEL: 'error' }
      })
      assert(
        migrated.code === 0,
        `migrations failed (exit ${migrated.code}): ${migrated.stderr || migrated.stdout}`
      )
      dbClient = new pg.Client({ connectionString: disposable.url })
      await dbClient.connect()
      const latest = Math.max(
        ...readdirSync(join(appDir, 'migrations'))
          .filter((file) => /^\d{4}_.*\.sql$/.test(file))
          .map((file) => Number(file.slice(0, 4)))
      )
      const [{ version }] = await query(
        'SELECT max(version)::int AS version FROM schema_migrations'
      )
      assert(version === latest, `expected migration ${latest}, found ${version}`)
      return `db=${disposable.name} migrations=1..${version}`
    })

    await step(STEPS[1], async () => {
      fake = await startFakeGitHub({
        ownerId,
        ownerLogin,
        installationId,
        appBotId,
        appSlug
      })
      appEnv = {
        PORT: String(appPort),
        PUBLIC_BASE_URL: baseUrl,
        DATABASE_URL: disposable.url,
        SESSION_SIGNING_KEY_ID: 'e2e-1',
        SESSION_SIGNING_KEY: sessionSigningKey,
        TOKEN_ENCRYPTION_KEY: encryptionKey,
        AUTH_ALLOWED_CLIENT_IDS: 'orca-desktop',
        AUTH_ORG_ID: 'kairo',
        AUTH_ORG_NAME: 'Kairo',
        TRUSTED_PROXY_HOPS: '0',
        SHUTDOWN_TIMEOUT_MS: '75000',
        GITHUB_WEBHOOK_SECRET: webhookSecret,
        GITHUB_APP_ID: '123456',
        GITHUB_APP_SLUG: appSlug,
        GITHUB_CLIENT_ID: 'e2e-client-id',
        GITHUB_CLIENT_SECRET: 'e2e-client-secret',
        GITHUB_API_BASE_URL: fake.origin,
        GITHUB_OAUTH_BASE_URL: fake.origin,
        LOG_LEVEL: 'error'
      }
      app = await startApp(appEnv)
      const ready = await requestJson('/readyz')
      expectStatus(ready, 200, 'readyz')
      return `readyz=200 port=${appPort} fakeGitHub=${fake.origin}`
    })

    await step(STEPS[2], async () => {
      const created = await runCommand(
        process.execPath,
        [
          tsxCli,
          'src/cli/account.ts',
          'create',
          '--email',
          email,
          '--password-stdin',
          '--totp-stdin'
        ],
        {
          cwd: appDir,
          env: {
            DATABASE_URL: disposable.url,
            TOKEN_ENCRYPTION_KEY: encryptionKey,
            LOG_LEVEL: 'error'
          },
          input: `${password}\n${totpSecret}\n`
        }
      )
      assert(created.code === 0, `account CLI failed: ${created.stderr || created.stdout}`)
      const output = JSON.parse(created.stdout)
      assert(UUID.test(output.created?.id ?? ''), 'account CLI did not return an account id')
      assert(output.totpSecret === undefined, 'account CLI echoed the TOTP secret')
      return `account=${output.created.id} stdin=password+totp`
    })

    await step(STEPS[3], async () => {
      const authorize = new URL(`${baseUrl}/v1/desktop/auth/authorize`)
      authorize.search = new URLSearchParams({
        client_id: 'orca-desktop',
        response_type: 'code',
        redirect_uri: redirectUri,
        scope: 'openid profile email offline_access',
        nonce,
        state,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        local_profile_id: localProfileId
      }).toString()
      const page = await fetch(authorize, { redirect: 'manual' })
      const html = await page.text()
      assert(page.status === 200, `authorize page: HTTP ${page.status}`)
      assert(!/<script/i.test(html), 'authorize page contains a script')
      const csp = page.headers.get('content-security-policy') ?? ''
      assert(csp.includes("default-src 'none'"), 'authorize page has no restrictive CSP')
      const form = hiddenFields(html)
      const csrf = form.get('csrf')
      assert(typeof csrf === 'string' && csrf.length > 0, 'authorize page has no CSRF field')
      const userCode = html.match(/<span class="code">([^<]+)<\/span>/)?.[1]
      assert(
        typeof userCode === 'string' && /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/.test(userCode),
        'authorize page has no user code'
      )
      form.set('email', email)
      form.set('password', password)
      form.set('totp', totp(totpSecret))
      form.set('decision', 'approve')
      const approval = await fetch(`${baseUrl}/v1/desktop/auth/authorize`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
        redirect: 'manual'
      })
      assert(
        approval.status === 302,
        `approval: expected 302, got ${approval.status} ${(await approval.text()).slice(0, 300)}`
      )
      const callback = new URL(approval.headers.get('location') ?? '')
      assert(
        callback.origin === `http://127.0.0.1:${callbackPort}`,
        `approval redirected to ${callback.origin}`
      )
      assert(callback.searchParams.get('state') === state, 'approval state mismatch')
      const code = callback.searchParams.get('code')
      assert(typeof code === 'string' && code.length > 0, 'approval returned no authorization code')
      authorizationCode = code
      return `page=200 csrf=yes userCode=${userCode} approval=302 code=${code.slice(0, 8)}…`
    })

    await step(STEPS[4], async () => {
      const session = await requestJson('/v1/desktop/auth/session', {
        method: 'POST',
        body: {
          code: authorizationCode,
          codeVerifier,
          nonce,
          redirectUri,
          state,
          localProfileId
        }
      })
      expectStatus(session, 200, 'session')
      assert(session.headers.get('cache-control') === 'no-store', 'session response is cacheable')
      const body = session.json
      assert(
        typeof body?.accessToken === 'string' && body.accessToken.length > 0,
        'session.accessToken'
      )
      assert(
        typeof body?.refreshToken === 'string' && body.refreshToken.length > 0,
        'session.refreshToken'
      )
      assert(
        typeof body?.expiresAt === 'number' && body.expiresAt > Date.now(),
        'session.expiresAt'
      )
      assert(UUID.test(body?.cloud?.userId ?? ''), 'session.cloud.userId is not a uuid')
      assert(
        body.cloud.cloudProfileId === body.cloud.userId,
        'session.cloud.cloudProfileId differs from userId'
      )
      assert(body.cloud.email === email, 'session.cloud.email')
      assert(body.cloud.activeOrgId === 'kairo', 'session.cloud.activeOrgId')
      assert(typeof body.cloud.linkedAt === 'number', 'session.cloud.linkedAt')
      assert(Array.isArray(body.organizations), 'session.organizations')
      assert(
        body.capabilities?.flags?.['connector.hostKey'] === true,
        'session.capabilities.flags[connector.hostKey]'
      )
      userId = body.cloud.userId
      refreshToken = body.refreshToken
      return `session=200 userId=${userId} expiresAt=${body.expiresAt}`
    })

    await step(STEPS[5], async () => {
      const refreshed = await requestJson('/v1/desktop/auth/refresh', {
        method: 'POST',
        body: { refreshToken }
      })
      expectStatus(refreshed, 200, 'refresh')
      assert(refreshed.json?.cloud?.userId === userId, 'cloud.userId changed across refresh')
      assert(refreshed.json?.refreshToken !== refreshToken, 'refresh token did not rotate')
      refreshedAccessToken = refreshed.json.accessToken
      return `refresh=200 userId=${refreshed.json.cloud.userId} rotated=yes`
    })

    await step(STEPS[6], async () => {
      const { privateKey, publicKey } = generateKeyPairSync('ed25519')
      const publicX = publicKey.export({ format: 'jwk' }).x
      machineId = `e2e-machine-${randomBytes(4).toString('hex')}`
      const signedAt = Date.now()
      const proofNonce = randomBytes(16).toString('base64url')
      const message = [
        'orca-connector-host-proof/v1',
        userId,
        machineId,
        publicX,
        String(signedAt),
        proofNonce,
        'mint'
      ].join('\n')
      const minted = await requestJson('/v1/desktop/auth/connector-token', {
        method: 'POST',
        token: refreshedAccessToken,
        body: {
          machineId,
          hostKey: {
            publicKey: publicX,
            signedAt,
            nonce: proofNonce,
            signature: sign(null, Buffer.from(message), privateKey).toString('base64url')
          }
        }
      })
      expectStatus(minted, 200, 'connector-token')
      const token = minted.json?.connectorToken
      assert(typeof token === 'string' && token.length > 0, 'connector-token returned no token')
      const claims = decodeJwt(token)
      assert(claims.sub === userId, `connector sub ${claims.sub} != cloud.userId ${userId}`)
      assert(claims.mid === machineId, `connector mid ${claims.mid} != ${machineId}`)
      assert(claims.aud === 'kairo-connector', `connector aud ${claims.aud}`)
      assert(claims.purpose === 'connector', `connector purpose ${claims.purpose}`)
      connectorToken = token
      return `machine=${machineId} sub=${claims.sub} mid=${claims.mid} aud=${claims.aud}`
    })

    await step(STEPS[7], async () => {
      const startBody = parseWith(
        ConnectorConnectStartRequestSchema,
        { v: 1 },
        'GitHub connect request'
      )
      const start = await requestJson('/v1/connector/github/connect', {
        method: 'POST',
        token: connectorToken,
        body: startBody
      })
      expectStatus(start, 200, 'GitHub connect')
      const started = parseWith(ConnectorConnectStartSchema, start.json, 'GitHub connect response')
      const startPage = await fetch(started.authorizeUrl, { redirect: 'manual' })
      assert(startPage.status === 302, `GitHub start page: HTTP ${startPage.status}`)
      const cookie = startPage.headers
        .getSetCookie()
        .map((value) => value.split(';')[0])
        .find((value) => value.startsWith('__Host-kairo_github_state='))
      assert(cookie !== undefined, 'GitHub start page set no state cookie')
      const fakeAuthorize = new URL(startPage.headers.get('location') ?? '')
      assert(
        fakeAuthorize.origin === fake.origin,
        `GitHub start redirected to ${fakeAuthorize.origin}, not the fake`
      )
      const fakePage = await fetch(fakeAuthorize, { redirect: 'manual' })
      assert(fakePage.status === 302, `fake GitHub authorize: HTTP ${fakePage.status}`)
      const callback = new URL(fakePage.headers.get('location') ?? '')
      assert(callback.origin === baseUrl, `fake GitHub redirected to ${callback.origin}`)
      const completed = await fetch(callback, {
        headers: { cookie },
        redirect: 'manual'
      })
      if (completed.status !== 302) {
        const detail = await completed.text()
        throw new Error(
          `GitHub callback: HTTP ${completed.status} ${detail.replaceAll(/\s+/g, ' ').slice(0, 300)} cookie=${cookie.slice(0, 40)} state=${callback.searchParams.get('state')?.slice(0, 8)}`
        )
      }
      const done = new URL(completed.headers.get('location') ?? '')
      assert(done.protocol === 'orca:', `GitHub callback redirected to ${done.protocol}`)
      const result = done.searchParams.get('t')
      assert(
        typeof result === 'string' && /^[A-Za-z0-9_-]{43}$/.test(result),
        'GitHub callback returned no result code'
      )
      const redeemBody = parseWith(
        ConnectorConnectRedeemRequestSchema,
        { v: 1, result },
        'GitHub redeem request'
      )
      const redeem = await requestJson('/v1/connector/github/connect/redeem', {
        method: 'POST',
        token: connectorToken,
        body: redeemBody
      })
      expectStatus(redeem, 200, 'GitHub redeem')
      const redeemed = parseWith(
        ConnectorConnectRedeemSchema,
        redeem.json,
        'GitHub redeem response'
      )
      assert(
        redeemed.identity.userId === ownerId,
        `redeemed GitHub user ${redeemed.identity.userId}`
      )
      assert(redeemed.install === 'installed', `GitHub install outcome ${redeemed.install}`)
      const stateResponse = await requestJson('/v1/connector/github/state', {
        token: connectorToken
      })
      expectStatus(stateResponse, 200, 'GitHub state')
      const githubState = parseWith(
        ConnectorGitHubStateSchema,
        stateResponse.json,
        'GitHub state response'
      )
      assert(githubState.account?.userId === ownerId, 'GitHub state account')
      assert(
        githubState.installations.some((entry) => entry.installationId === String(installationId)),
        'GitHub state does not list the installation'
      )
      const [{ app_bot_user_id: storedBotId }] = await query(
        'SELECT app_bot_user_id FROM github_app_settings WHERE singleton'
      )
      assert(
        String(storedBotId) === String(appBotId),
        'the App bot id was not resolved from the fake'
      )
      return `installation=${installationId} owner=${ownerId} botId=${storedBotId} install=installed`
    })

    await step(STEPS[8], async () => {
      const hello = {
        v: 1,
        contract: 1,
        hostName: 'e2e-protocol-host',
        platform: 'linux',
        runtime: 'desktop',
        orcaVersion: '1.0.0',
        promptKinds: ['approval'],
        features: ['trigger'],
        sources: ['github'],
        bots: [
          {
            id: 'e2e-bot',
            name: 'E2E Bot',
            agent: 'opencode',
            members: [],
            paused: false,
            sharedAppWorkspaces: [
              {
                source: 'github',
                workspaceId: String(installationId),
                members: [ownerId]
              }
            ]
          }
        ],
        triggers: [
          {
            id: 'e2e-trigger',
            automationId: 'e2e-automation',
            botId: 'e2e-bot',
            source: 'github',
            event: 'pr_opened',
            in: [repoFullName],
            fromOwner: true,
            graceMinutes: 5
          }
        ]
      }
      parseWith(ConnectorHelloRequestSchema, hello, 'hello request')
      const sent = await requestJson('/v1/connector/hello', {
        method: 'PUT',
        token: connectorToken,
        body: hello
      })
      expectStatus(sent, 200, 'hello')
      const response = parseWith(ConnectorHelloResponseSchema, sent.json, 'hello response')
      assert(Number.isInteger(response.helloRev) && response.helloRev >= 1, 'helloRev')
      assert(
        Array.isArray(response.features) && response.features.includes('triggers.own'),
        `hello features: ${JSON.stringify(response.features)}`
      )
      helloRev = response.helloRev
      return `helloRev=${helloRev} features=${response.features.join(',')}`
    })

    await step(STEPS[9], async () => {
      const payload = {
        action: 'opened',
        installation: { id: installationId },
        repository: {
          id: pr.repoId,
          full_name: repoFullName,
          html_url: `https://github.com/${repoFullName}`
        },
        sender: { id: Number(ownerId), login: ownerLogin },
        pull_request: {
          id: pr.id,
          number: pr.number,
          title: pr.title,
          html_url: `https://github.com/${repoFullName}/pull/${pr.number}`,
          merged: false,
          created_at: createdAt,
          updated_at: createdAt,
          head: {
            ref: pr.headRef,
            sha: pr.headSha,
            repo: { id: pr.repoId }
          }
        }
      }
      const raw = JSON.stringify(payload)
      const secret = BREAK === 'signature' ? `${webhookSecret}-wrong` : webhookSecret
      const signature = `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`
      const response = await fetch(`${baseUrl}/webhooks/github`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-github-event': 'pull_request',
          'x-github-delivery': randomUUID(),
          'x-hub-signature-256': signature
        },
        body: raw
      })
      const body = await response.text()
      assert(
        response.status === 204,
        `webhook: expected HTTP 204, got ${response.status} ${body.slice(0, 300)}`
      )
      const [{ count }] = await query(
        "SELECT count(*)::int AS count FROM deliveries WHERE kind = 'trigger'"
      )
      assert(count === 1, `expected one queued trigger delivery, found ${count}`)
      webhookRaw = raw
      return `webhook=204 key=${pr.id}:opened:${pr.headSha.slice(0, 8)}… queued=${count}`
    })

    await step(STEPS[10], async () => {
      const pollBody = parseWith(
        ConnectorPollRequestSchema,
        { v: 1, helloRev, holdMs: 5_000 },
        'poll request'
      )
      const polled = await requestJson('/v1/connector/poll', {
        method: 'POST',
        token: connectorToken,
        body: pollBody
      })
      expectStatus(polled, 200, 'poll')
      const response = parseWith(ConnectorPollResponseSchema, polled.json, 'poll response')
      assert(
        response.deliveries.length === 1,
        `expected one delivery, got ${response.deliveries.length}`
      )
      assert(
        response.unsettled === undefined || response.unsettled.length === 0,
        'first poll unexpectedly listed unsettled deliveries'
      )
      delivery = response.deliveries[0]
      parseWith(ConnectorDeliverySchema, delivery, 'delivery')
      await assertClientMirror(delivery)
      deliveryId = delivery.deliveryId
      assert(delivery.kind === 'trigger', `delivery kind ${delivery.kind}`)
      assert(delivery.automationId === 'e2e-automation', 'delivery.automationId')
      assert(delivery.triggerId === 'e2e-trigger', 'delivery.triggerId')
      assert(delivery.botId === 'e2e-bot', 'delivery.botId')
      assert(delivery.seq === 1, `delivery.seq ${delivery.seq}`)
      assert(
        delivery.conversation.source === 'github' &&
          delivery.conversation.externalId === `${repoFullName}#${pr.number}`,
        `delivery.conversation ${JSON.stringify(delivery.conversation)}`
      )
      assert(
        delivery.event.key === `${pr.id}:opened:${pr.headSha}`,
        `delivery.event.key ${delivery.event.key}`
      )
      assert(delivery.event.actorId === ownerId, `delivery.event.actorId ${delivery.event.actorId}`)
      assert(delivery.event.fromOwner === true, 'delivery.event.fromOwner is not true')
      assert(
        delivery.event.subject === `${repoFullName}#${pr.number}`,
        `delivery.event.subject ${delivery.event.subject}`
      )
      assert(delivery.event.occurredAt === Date.parse(createdAt), 'delivery.event.occurredAt')
      assert(delivery.event.actor === ownerLogin, `delivery.event.actor ${delivery.event.actor}`)
      assert(delivery.event.place === repoFullName, `delivery.event.place ${delivery.event.place}`)
      assert(
        delivery.event.url === `https://github.com/${repoFullName}/pull/${pr.number}`,
        `delivery.event.url ${delivery.event.url}`
      )
      assert(delivery.event.text === pr.title, `delivery.event.text ${delivery.event.text}`)
      assert(delivery.event.pr?.repoId === String(pr.repoId), 'delivery.event.pr.repoId')
      assert(delivery.event.pr?.number === pr.number, 'delivery.event.pr.number')
      assert(delivery.event.pr?.headRef === pr.headRef, 'delivery.event.pr.headRef')
      assert(delivery.event.pr?.headSha === pr.headSha, 'delivery.event.pr.headSha')
      assert(delivery.event.pr?.headRepoId === String(pr.repoId), 'delivery.event.pr.headRepoId')
      assert(delivery.expiresAt > Date.now(), 'delivery already expired')
      return `poll=200 delivery=${deliveryId} seq=${delivery.seq} contract=ok mirror=ok`
    })

    // Isolation and recovery run before the final done: a settled delivery gives a second machine
    // nothing to fail to see and a restarted process nothing to re-offer.
    await step(STEPS[11], async () => {
      const { privateKey, publicKey } = generateKeyPairSync('ed25519')
      const publicX = publicKey.export({ format: 'jwk' }).x
      machine2Id = `e2e-machine2-${randomBytes(4).toString('hex')}`
      const signedAt = Date.now()
      const proofNonce = randomBytes(16).toString('base64url')
      const message = [
        'orca-connector-host-proof/v1',
        userId,
        machine2Id,
        publicX,
        String(signedAt),
        proofNonce,
        'mint'
      ].join('\n')
      const minted = await requestJson('/v1/desktop/auth/connector-token', {
        method: 'POST',
        token: refreshedAccessToken,
        body: {
          machineId: machine2Id,
          hostKey: {
            publicKey: publicX,
            signedAt,
            nonce: proofNonce,
            signature: sign(null, Buffer.from(message), privateKey).toString('base64url')
          }
        }
      })
      expectStatus(minted, 200, 'machine 2 connector-token')
      token2 = minted.json.connectorToken
      const claims2 = decodeJwt(token2)
      assert(claims2.sub === userId, 'machine 2 sub')
      assert(claims2.mid === machine2Id, 'machine 2 mid')
      const hello2 = {
        v: 1,
        contract: 1,
        hostName: 'e2e-protocol-host-2',
        platform: 'linux',
        runtime: 'desktop',
        orcaVersion: '1.0.0',
        promptKinds: [],
        features: ['trigger'],
        sources: ['github'],
        bots: [],
        triggers: []
      }
      parseWith(ConnectorHelloRequestSchema, hello2, 'machine 2 hello request')
      const sentHello = await requestJson('/v1/connector/hello', {
        method: 'PUT',
        token: token2,
        body: hello2
      })
      expectStatus(sentHello, 200, 'machine 2 hello')
      helloRev2 = parseWith(
        ConnectorHelloResponseSchema,
        sentHello.json,
        'machine 2 hello response'
      ).helloRev
      const polled = await requestJson('/v1/connector/poll', {
        method: 'POST',
        token: token2,
        body: parseWith(
          ConnectorPollRequestSchema,
          { v: 1, helloRev: helloRev2, holdMs: 0 },
          'machine 2 poll request'
        )
      })
      expectStatus(polled, 200, 'machine 2 poll')
      const pollResponse = parseWith(
        ConnectorPollResponseSchema,
        polled.json,
        'machine 2 poll response'
      )
      assert(
        pollResponse.deliveries.length === 0,
        `machine 2 saw ${pollResponse.deliveries.length} of machine 1's deliveries`
      )
      const acked = await requestJson('/v1/connector/acks', {
        method: 'POST',
        token: token2,
        body: parseWith(
          ConnectorAcksRequestSchema,
          {
            v: 1,
            helloRev: helloRev2,
            acks: [
              {
                deliveryId,
                step: 'done',
                result: { outcome: 'accepted' }
              }
            ]
          },
          'machine 2 ack request'
        )
      })
      expectStatus(acked, 204, 'machine 2 ack')
      assert(acked.text.length === 0, 'machine 2 ack returned a body')
      const [row] = await query('SELECT state FROM deliveries WHERE id = $1', [deliveryId])
      assert(row?.state === 'queued', `machine 2 ack changed machine 1's delivery to ${row?.state}`)
      return `machine2=${machine2Id} poll=200 deliveries=0 ack=204 noop state=queued`
    })

    await step(STEPS[12], async () => {
      const previous = app
      await stopApp(previous)
      app = await startApp(appEnv)
      const holdMs = CONNECTOR_LIMITS.leaseMs + 5_000
      const started = Date.now()
      const polled = await requestJson('/v1/connector/poll', {
        method: 'POST',
        token: connectorToken,
        body: parseWith(
          ConnectorPollRequestSchema,
          { v: 1, helloRev, holdMs },
          'recovery poll request'
        )
      })
      expectStatus(polled, 200, 'recovery poll')
      const response = parseWith(ConnectorPollResponseSchema, polled.json, 'recovery poll response')
      assert(
        response.deliveries.length === 1,
        `recovery poll returned ${response.deliveries.length} deliveries`
      )
      const again = response.deliveries[0]
      parseWith(ConnectorDeliverySchema, again, 're-offered delivery')
      assert(
        again.deliveryId === deliveryId,
        `re-offered ${again.deliveryId}, expected ${deliveryId}`
      )
      assert(again.seq === delivery.seq, 're-offered delivery changed seq')
      assert(again.event.key === delivery.event.key, 're-offered delivery changed event key')
      return `restart=ok reoffered=${again.deliveryId} waited=${Math.round(
        (Date.now() - started) / 1_000
      )}s`
    })

    await step(STEPS[13], async () => {
      const ackBody = {
        v: 1,
        helloRev: BREAK === 'ack' ? helloRev + 1 : helloRev,
        acks: [
          {
            deliveryId,
            step: 'done',
            result: { outcome: 'accepted' }
          }
        ]
      }
      parseWith(ConnectorAcksRequestSchema, ackBody, 'ack request')
      const acked = await requestJson('/v1/connector/acks', {
        method: 'POST',
        token: connectorToken,
        body: ackBody
      })
      expectStatus(acked, 204, 'ack')
      assert(acked.text.length === 0, 'ack returned a body')
      const [row] = await query('SELECT state FROM deliveries WHERE id = $1', [deliveryId])
      assert(row?.state === 'done', `delivery state ${row?.state}`)
      return `ack=204 delivery=${deliveryId} state=done`
    })

    await step(STEPS[14], async () => {
      const polled = await requestJson('/v1/connector/poll', {
        method: 'POST',
        token: connectorToken,
        body: parseWith(
          ConnectorPollRequestSchema,
          { v: 1, helloRev, holdMs: 0 },
          'post-ack poll request'
        )
      })
      expectStatus(polled, 200, 'post-ack poll')
      const response = parseWith(ConnectorPollResponseSchema, polled.json, 'post-ack poll response')
      assert(
        response.deliveries.length === 0,
        `post-ack poll returned ${response.deliveries.length}`
      )
      assert(
        response.unsettled === undefined || response.unsettled.length === 0,
        'post-ack poll listed unsettled deliveries'
      )
      return 'poll=200 deliveries=0 unsettled=0'
    })

    await step(STEPS[15], async () => {
      const raw = webhookRaw
      const signature = `sha256=${createHmac('sha256', webhookSecret).update(raw).digest('hex')}`
      const response = await fetch(`${baseUrl}/webhooks/github`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-github-event': 'pull_request',
          'x-github-delivery': randomUUID(),
          'x-hub-signature-256': signature
        },
        body: raw
      })
      const text = await response.text()
      assert(
        response.status === 204,
        `duplicate webhook: expected HTTP 204, got ${response.status} ${text.slice(0, 300)}`
      )
      const [deliveryRows] = await query('SELECT count(*)::int AS count FROM deliveries')
      assert(deliveryRows.count === 1, `duplicate webhook made ${deliveryRows.count} deliveries`)
      const [webhookRows] = await query('SELECT count(*)::int AS count FROM webhook_deliveries')
      assert(webhookRows.count === 1, `duplicate webhook made ${webhookRows.count} dedupe rows`)
      const polled = await requestJson('/v1/connector/poll', {
        method: 'POST',
        token: connectorToken,
        body: parseWith(
          ConnectorPollRequestSchema,
          { v: 1, helloRev, holdMs: 0 },
          'duplicate webhook poll request'
        )
      })
      expectStatus(polled, 200, 'duplicate webhook poll')
      const pollResponse = parseWith(
        ConnectorPollResponseSchema,
        polled.json,
        'duplicate webhook poll response'
      )
      assert(pollResponse.deliveries.length === 0, 'a duplicate webhook produced a second delivery')
      return `webhook=204 deliveries=1 dedupeRows=1 polled=0`
    })

    await step(STEPS[16], async () => {
      const [{ count: doneCount }] = await query(
        "SELECT count(*)::int AS count FROM deliveries WHERE state = 'done'"
      )
      assert(doneCount === 1, `expected one done delivery, found ${doneCount}`)
      const [{ count: auditCount }] = await query(
        `SELECT count(*)::int AS count
           FROM audit_events
          WHERE kind = 'connector_delivery_settled'
            AND detail->>'deliveryId' = $1`,
        [deliveryId]
      )
      assert(auditCount === 1, `expected one settlement audit event, found ${auditCount}`)
      const [row] = await query('SELECT result FROM deliveries WHERE id = $1', [deliveryId])
      assert(row?.result?.outcome === 'accepted', `delivery result ${JSON.stringify(row?.result)}`)
      const second = await requestJson('/v1/connector/acks', {
        method: 'POST',
        token: connectorToken,
        body: parseWith(
          ConnectorAcksRequestSchema,
          {
            v: 1,
            helloRev,
            acks: [{ deliveryId, step: 'done', result: { outcome: 'accepted' } }]
          },
          'second ack request'
        )
      })
      expectStatus(second, 204, 'second ack')
      const [{ count: stillDone }] = await query(
        "SELECT count(*)::int AS count FROM deliveries WHERE state = 'done'"
      )
      assert(stillDone === 1, `second ack changed the done count to ${stillDone}`)
      const [{ count: stillAudit }] = await query(
        `SELECT count(*)::int AS count
           FROM audit_events
          WHERE kind = 'connector_delivery_settled'
            AND detail->>'deliveryId' = $1`,
        [deliveryId]
      )
      assert(stillAudit === 1, `second ack made ${stillAudit} settlement audit events`)
      return `done=1 audit=1 outcome=accepted secondAck=204 noop`
    })
  } finally {
    await cleanup()
  }

  if (failure !== null) {
    throw failure
  }
}

let exitCode = 0
try {
  await main()
} catch (error) {
  exitCode = 1
  const message = error instanceof Error ? error.message : String(error)
  process.stderr.write(`\nHARNESS FAILED: ${message}\n`)
  if (appLog.trim().length > 0) {
    process.stderr.write(`\napp log (tail):\n${appLog.trim().split('\n').slice(-15).join('\n')}\n`)
  }
} finally {
  printTable()
  const missing = STEPS.filter((name) => !results.has(name))
  if (missing.length > 0) {
    exitCode = 1
    process.stderr.write(
      `\n${missing.length} step(s) were skipped, which is a failure:\n${missing
        .map((name) => `  - ${name}`)
        .join('\n')}\n`
    )
  }
  const failed = [...results.entries()].filter(([, result]) => result.status !== 'PASS')
  if (failed.length > 0) {
    exitCode = 1
  }
  process.exitCode = exitCode
}
