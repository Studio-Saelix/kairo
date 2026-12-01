import { z } from 'zod'
import { LOG_LEVELS, type LogLevel } from './logger.js'

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/
const KEY_ID = /^[A-Za-z0-9._-]{1,64}$/

const emptyAsUndefined = (value: unknown): unknown => (value === '' ? undefined : value)

const optionalText = z.preprocess(emptyAsUndefined, z.string().min(1).optional())

function base64Key(minBytes: number) {
  return z
    .string()
    .refine((value) => BASE64.test(value), { message: 'must be standard base64', abort: true })
    .refine(
      (value) => Buffer.from(value, 'base64').length >= minBytes,
      `must decode to at least ${minBytes} bytes`
    )
}

const publicBaseUrl = z.string().superRefine((value, ctx) => {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    ctx.addIssue({ code: 'custom', message: 'must be an absolute URL' })
    return
  }
  const loopbackHttp = url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)
  if (url.protocol !== 'https:' && !loopbackHttp) {
    ctx.addIssue({ code: 'custom', message: 'must use https (http is allowed on loopback only)' })
  }
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    ctx.addIssue({
      code: 'custom',
      message: 'must be an origin with no path, query or credentials'
    })
  }
})

const databaseUrlSchema = z.string().refine((value) => {
  try {
    return ['postgres:', 'postgresql:'].includes(new URL(value).protocol)
  } catch {
    return false
  }
}, 'must be a postgres:// or postgresql:// URL')

const EnvSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65_535).default(8080),
  PUBLIC_BASE_URL: publicBaseUrl,
  DATABASE_URL: databaseUrlSchema,
  LOG_LEVEL: z.preprocess(emptyAsUndefined, z.enum(LOG_LEVELS).default('info')),
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(10_000),
  SESSION_SIGNING_KEY: base64Key(32),
  SESSION_SIGNING_KEY_ID: z.string().regex(KEY_ID, 'must be 1-64 of [A-Za-z0-9._-]'),
  // Later phases (identity, GitHub ingress) read these; absent is valid until then.
  TOKEN_ENCRYPTION_KEY: z.preprocess(emptyAsUndefined, base64Key(32).optional()),
  GITHUB_APP_ID: z.preprocess(
    emptyAsUndefined,
    z.string().regex(/^\d+$/, 'must be numeric').optional()
  ),
  GITHUB_APP_CLIENT_ID: optionalText,
  GITHUB_APP_CLIENT_SECRET: optionalText,
  GITHUB_APP_PRIVATE_KEY: z.preprocess(
    emptyAsUndefined,
    z.string().includes('-----BEGIN', { message: 'must be PEM text' }).optional()
  ),
  GITHUB_WEBHOOK_SECRET: optionalText
})

export type Config = Readonly<{
  port: number
  publicBaseUrl: string
  databaseUrl: string
  logLevel: LogLevel
  shutdownTimeoutMs: number
  session: Readonly<{ signingKey: string; signingKeyId: string }>
  tokenEncryptionKey: string | undefined
  github: Readonly<{
    appId: string | undefined
    clientId: string | undefined
    clientSecret: string | undefined
    privateKey: string | undefined
    webhookSecret: string | undefined
  }>
}>

export class ConfigError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`Invalid configuration:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`)
    this.name = 'ConfigError'
  }
}

// Issue messages come from the schema above, never from the input, so secrets are not echoed.
function formatIssues(
  issues: readonly z.core.$ZodIssue[],
  env: Record<string, string | undefined>
): string[] {
  return issues.map((issue) => {
    const key = issue.path.join('.') || '(root)'
    const missing = issue.code === 'invalid_type' && env[key] === undefined
    return `${key}: ${missing ? 'is required' : issue.message}`
  })
}

export function parseConfig(env: Record<string, string | undefined>): Config {
  const result = EnvSchema.safeParse(env)
  if (!result.success) throw new ConfigError(formatIssues(result.error.issues, env))
  const e = result.data
  return Object.freeze({
    port: e.PORT,
    publicBaseUrl: new URL(e.PUBLIC_BASE_URL).origin,
    databaseUrl: e.DATABASE_URL,
    logLevel: e.LOG_LEVEL,
    shutdownTimeoutMs: e.SHUTDOWN_TIMEOUT_MS,
    session: Object.freeze({
      signingKey: e.SESSION_SIGNING_KEY,
      signingKeyId: e.SESSION_SIGNING_KEY_ID
    }),
    tokenEncryptionKey: e.TOKEN_ENCRYPTION_KEY,
    github: Object.freeze({
      appId: e.GITHUB_APP_ID,
      clientId: e.GITHUB_APP_CLIENT_ID,
      clientSecret: e.GITHUB_APP_CLIENT_SECRET,
      privateKey: e.GITHUB_APP_PRIVATE_KEY,
      webhookSecret: e.GITHUB_WEBHOOK_SECRET
    })
  })
}

// The migration runner needs only the database, not the service's secrets.
export function parseDatabaseUrl(env: Record<string, string | undefined>): string {
  const result = z.object({ DATABASE_URL: databaseUrlSchema }).safeParse(env)
  if (!result.success) throw new ConfigError(formatIssues(result.error.issues, env))
  return result.data.DATABASE_URL
}

const presence = (value: string | undefined): 'present' | 'absent' =>
  value === undefined ? 'absent' : 'present'

// Safe to log: secrets appear only as present/absent.
export function describeConfig(config: Config): Record<string, unknown> {
  return {
    port: config.port,
    publicBaseUrl: config.publicBaseUrl,
    logLevel: config.logLevel,
    sessionSigningKeyId: config.session.signingKeyId,
    secrets: {
      DATABASE_URL: presence(config.databaseUrl),
      SESSION_SIGNING_KEY: presence(config.session.signingKey),
      TOKEN_ENCRYPTION_KEY: presence(config.tokenEncryptionKey),
      GITHUB_APP_CLIENT_SECRET: presence(config.github.clientSecret),
      GITHUB_APP_PRIVATE_KEY: presence(config.github.privateKey),
      GITHUB_WEBHOOK_SECRET: presence(config.github.webhookSecret)
    },
    github: { appId: config.github.appId ?? null, clientId: config.github.clientId ?? null }
  }
}
