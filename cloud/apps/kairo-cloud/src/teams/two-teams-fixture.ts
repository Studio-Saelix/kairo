import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createArtifactBlobStore } from '../artifacts/artifact-blob-store.js'
import { createArtifactRoutes } from '../artifacts/artifact-service.js'
import { hashPassword } from '../auth/password.js'
import { decodeEncryptionKey, sealSecret } from '../auth/secret-box.js'
import { loadSigningKeys } from '../auth/signing-keys.js'
import { totpAt } from '../auth/totp.js'
import { parseConfig } from '../config.js'
import { createDeliveryNotifier } from '../connector/connector-notifier.js'
import { createConnectorRoutes } from '../connector/connector-service.js'
import { createConsoleRoutes } from '../console/console-service.js'
import { latestVersion, loadMigrations, migrate } from '../db/migrate.js'
import { createDatabase, type Database } from '../db/pool.js'
import { hostProofMessage } from '../identity/host-proof.js'
import { createIdentityRoutes } from '../identity/identity-service.js'
import { createLogger } from '../logger.js'
import { createApp } from '../server.js'
import { createSkillRoutes } from '../skills/skill-service.js'
import { deriveSkillSecrets } from '../skills/skill-signing.js'
import { createSkillBlobStore } from '../skills/skill-storage.js'
import { createGitHubWebhookRoutes } from '../webhooks/github-webhook-service.js'
import { createTeamFor } from './team-store.js'

export const ORIGIN = 'https://cloud.test'
export const ARTIFACTS_ORIGIN = 'https://pages.test'
export const WEBHOOK_SECRET = 'webhook-secret'
export const PASSWORD = 'correct horse battery staple'
const LOOPBACK = 'http://127.0.0.1:49152/auth/callback'

const sha256url = (value: string): string => createHash('sha256').update(value).digest('base64url')

export type Person = Readonly<{ id: string; email: string; secret: string }>
export type DesktopSession = Readonly<{
  accessToken: string
  refreshToken: string
  cloud: Record<string, unknown>
}>
export type ConsoleSession = Readonly<{ cookie: string; csrf: string }>
export type HostKey = Readonly<{ privateKey: KeyObject; x: string }>

export function newHostKey(): HostKey {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  return { privateKey, x: String(publicKey.export({ format: 'jwk' }).x) }
}

export const bearer = (token: string): Record<string, string> => ({ authorization: `Bearer ${token}` })

/** The whole service on one database, and the people and machines that use it. */
export async function startTwoTeamsWorld(databaseUrl: string) {
  const schema = `kairo_teams_test_${randomBytes(6).toString('hex')}`
  const logger = createLogger('error', () => {})
  const url = new URL(databaseUrl)
  const admin = createDatabase(url.href, logger)
  await admin.query(`CREATE SCHEMA ${schema}`)
  url.searchParams.set('options', `-c search_path=${schema},public`)
  const db: Database = createDatabase(url.href, logger)
  await migrate(db, loadMigrations())

  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const material = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
  const sealedWith = randomBytes(32).toString('base64')
  const config = parseConfig({
    PUBLIC_BASE_URL: ORIGIN,
    KAIRO_ARTIFACTS_PUBLIC_URL: ARTIFACTS_ORIGIN,
    DATABASE_URL: databaseUrl,
    SESSION_SIGNING_KEY: material,
    SESSION_SIGNING_KEY_ID: 'test-1',
    TOKEN_ENCRYPTION_KEY: sealedWith,
    AUTH_ORG_ID: 'org-configured',
    AUTH_ORG_NAME: 'Configured',
    GITHUB_APP_ID: '123456',
    GITHUB_APP_SLUG: 'kairo-test',
    GITHUB_CLIENT_ID: 'client-id',
    GITHUB_CLIENT_SECRET: 'client-secret',
    // Nothing listens here: no test may reach GitHub.
    GITHUB_API_BASE_URL: 'http://127.0.0.1:9',
    GITHUB_OAUTH_BASE_URL: 'http://127.0.0.1:9'
  })
  const keys = loadSigningKeys({ kid: 'test-1', material }, undefined)
  const encryptionKey = decodeEncryptionKey(sealedWith)
  const files = await mkdtemp(join(tmpdir(), 'kairo-teams-'))
  const blobs = createArtifactBlobStore(join(files, 'artifacts'))
  const notifier = createDeliveryNotifier(url.href, logger)
  const passwordHash = await hashPassword(PASSWORD)
  const expectedMigration = latestVersion(loadMigrations())
  let clock = Date.now()
  const now = (): number => clock

  const buildApp = () =>
    createApp({
      version: 'test',
      db,
      expectedMigration,
      logger,
      identity: createIdentityRoutes({ db, logger, config, keys, encryptionKey, now }),
      connector: createConnectorRoutes({
        db,
        logger,
        keys,
        issuer: ORIGIN,
        notifier,
        encryptionKey,
        pollHoldMs: 0,
        recheckMs: 10,
        github: { config: config.github, publicBaseUrl: ORIGIN }
      }),
      webhooks: createGitHubWebhookRoutes({ db, logger, secret: WEBHOOK_SECRET }),
      artifacts: createArtifactRoutes({
        db,
        logger,
        keys,
        issuer: ORIGIN,
        publicUrl: ARTIFACTS_ORIGIN,
        blobs
      }),
      skills: createSkillRoutes({
        db,
        logger,
        keys,
        issuer: ORIGIN,
        blobs: createSkillBlobStore(join(files, 'skills')),
        secrets: deriveSkillSecrets(material),
        quota: { maxPackagesPerAccount: 100, maxBytesPerAccount: 100_000_000 }
      }),
      console: createConsoleRoutes({
        db,
        logger,
        config,
        encryptionKey,
        expectedMigration,
        blobs,
        notifier,
        now
      }),
      hosts: {
        identity: new URL(ORIGIN).host,
        artifacts: new URL(ARTIFACTS_ORIGIN).host,
        trustedProxyHops: 0
      }
    })
  let app = buildApp()

  const request = async (path: string, init: RequestInit = {}, origin = ORIGIN): Promise<Response> =>
    app.request(`${origin}${path}`, {
      ...init,
      headers: { host: new URL(origin).host, ...(init.headers as Record<string, string>) }
    })
  const sendJson = (
    path: string,
    body: unknown,
    headers: Record<string, string> = {},
    method = 'POST'
  ): Promise<Response> =>
    request(path, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body)
    })
  const sendForm = (
    path: string,
    fields: Record<string, string>,
    headers: Record<string, string> = {}
  ): Promise<Response> =>
    request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
      body: new URLSearchParams(fields).toString()
    })

  // A code works once, so each one is from a later half minute.
  const freshCode = (person: Person): string => {
    clock += 30_000
    return String(totpAt(person.secret, clock))
  }

  const authorize = async (person: Person, query: URLSearchParams, cookie = ''): Promise<string> => {
    const path = '/v1/desktop/auth/authorize'
    const page = await request(`${path}?${query}`, { headers: { cookie } })
    const answer = await sendForm(path, {
      ...Object.fromEntries(query),
      csrf: hiddenField(await page.text(), 'csrf'),
      decision: 'approve',
      email: person.email,
      password: PASSWORD,
      totp: freshCode(person)
    })
    const location = answer.headers.get('location')
    if (!location) {
      throw new Error(`sign-in answered ${answer.status}`)
    }
    return location
  }

  const signInDesktop = async (person: Person): Promise<DesktopSession> => {
    const verifier = randomBytes(32).toString('base64url')
    const query = new URLSearchParams({
      client_id: 'orca-desktop',
      response_type: 'code',
      redirect_uri: LOOPBACK,
      scope: 'openid profile email offline_access',
      nonce: randomBytes(12).toString('base64url'),
      state: randomBytes(12).toString('base64url'),
      code_challenge: sha256url(verifier),
      code_challenge_method: 'S256',
      local_profile_id: 'profile-1'
    })
    const code = new URL(await authorize(person, query)).searchParams.get('code')
    const session = await sendJson('/v1/desktop/auth/session', {
      code,
      codeVerifier: verifier,
      nonce: query.get('nonce'),
      redirectUri: LOOPBACK,
      state: query.get('state'),
      localProfileId: 'profile-1'
    })
    return (await session.json()) as DesktopSession
  }

  const signInConsole = async (person: Person): Promise<ConsoleSession> => {
    const start = await request('/admin/login')
    const login = cookiesOf(start)
    const query = new URL(String(start.headers.get('location'))).searchParams
    const callback = new URL(await authorize(person, query, login))
    const landed = await request(`${callback.pathname}${callback.search}`, {
      headers: { cookie: login }
    })
    const cookie = cookiesOf(landed)
      .split('; ')
      .filter((pair) => pair.startsWith('__Host-kairo-console='))
      .join('; ')
    const shell = await (await request('/admin', { headers: { cookie } })).text()
    return { cookie, csrf: /name="csrf-token" content="([^"]*)"/.exec(shell)?.[1] ?? '' }
  }

  const connect = async (
    person: Person,
    session: Pick<DesktopSession, 'accessToken'>,
    machineId: string,
    key: HostKey = newHostKey(),
    mode: 'mint' | 'reset' = 'mint'
  ): Promise<{ status: number; token: string; error: string }> => {
    const nonce = randomBytes(12).toString('base64url')
    const message = { userId: person.id, machineId, publicKey: key.x, signedAt: clock, nonce, mode }
    const answer = await sendJson(
      '/v1/desktop/auth/connector-token',
      {
        machineId,
        hostKey: {
          publicKey: key.x,
          signedAt: clock,
          nonce,
          signature: sign(null, Buffer.from(hostProofMessage(message)), key.privateKey).toString('base64url'),
          ...(mode === 'reset' ? { reset: true } : {})
        }
      },
      bearer(session.accessToken)
    )
    const body = (await answer.json()) as Record<string, unknown>
    return {
      status: answer.status,
      token: String(body.connectorToken ?? ''),
      error: String(body.error ?? '')
    }
  }

  const consoleAction = (
    person: Person,
    session: ConsoleSession,
    path: string,
    totp = freshCode(person)
  ): Promise<Response> =>
    sendJson(path, { totp }, { cookie: session.cookie, 'x-kairo-csrf': session.csrf, origin: ORIGIN })

  const addPerson = async (email: string, team: string | null): Promise<Person> => {
    const secret = email.startsWith('a') ? 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP' : 'KRSXG5CTMVRXEZLUKRSXG5CTMVRXEZLU'
    const inserted = await db.query(
      `INSERT INTO accounts (email, password_hash, totp_secret) VALUES ($1, $2, $3) RETURNING id`,
      [email, passwordHash, sealSecret(encryptionKey, secret)]
    )
    const id = String(inserted.rows[0]?.id)
    await createTeamFor(db, { accountId: id, name: team, fallbackName: 'Team' })
    return { id, email, secret }
  }

  return {
    db,
    app: () => app,
    request,
    sendJson,
    sendForm,
    freshCode,
    signInDesktop,
    signInConsole,
    connect,
    consoleAction,
    addPerson,
    /** Empties the service and forgets its limits. */
    reset: async (): Promise<void> => {
      await db.query('TRUNCATE accounts, teams, audit_events, server_sign_in_requests, github_app_settings RESTART IDENTITY CASCADE')
      clock = Date.now()
      app = buildApp()
    },
    stop: async (): Promise<void> => {
      await notifier.close()
      await db.close()
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
      await admin.close()
      await rm(files, { recursive: true, force: true })
    }
  }
}

export type TwoTeamsWorld = Awaited<ReturnType<typeof startTwoTeamsWorld>>

export function hiddenField(page: string, name: string): string {
  return new RegExp(`name="${name}" value="([^"]*)"`).exec(page)?.[1] ?? ''
}

function cookiesOf(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((value) => String(value.split(';')[0]))
    .filter((pair) => !pair.endsWith('='))
    .join('; ')
}
