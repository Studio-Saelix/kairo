import { z } from 'zod'
import { LOG_LEVELS, type LogLevel } from './logger.js'

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/
const KEY_ID = /^[A-Za-z0-9._-]{1,64}$/

const emptyAsUndefined = (value: unknown): unknown => (value === '' ? undefined : value)

// A kill switch: only the exact spellings turn the surface on, so a typo fails closed.
const skillSharingEnabled = z.preprocess(
  emptyAsUndefined,
  z
    .enum(['true', 'false', '1', '0'])
    .default('false')
    .transform((value) => value === 'true' || value === '1')
)

const absolutePath = z
  .string()
  .min(1)
  .refine((value) => value.startsWith('/'), 'must be an absolute path')

const optionalText = z.preprocess(emptyAsUndefined, z.string().min(1).optional())

// GitHub signs with the secret's raw bytes; anything shorter than 32 is guessable.
const webhookSecret = z.preprocess(
  emptyAsUndefined,
  z
    .string()
    .min(1)
    .refine((value) => Buffer.byteLength(value, 'utf8') >= 32, 'must be at least 32 bytes')
    .optional()
)

// Epoch milliseconds or an ISO-8601 instant, for an optional key retirement deadline.
const optionalInstant = z.preprocess(emptyAsUndefined, z.string().min(1).optional())

function parseInstant(value: string): number {
  const parsed = /^\d+$/.test(value) ? Number(value) : Date.parse(value)
  if (!Number.isFinite(parsed)) {
    throw new Error('must be epoch milliseconds or an ISO-8601 instant')
  }
  return parsed
}

function base64Key(minBytes: number) {
  return z
    .string()
    .refine((value) => BASE64.test(value), { message: 'must be standard base64', abort: true })
    .refine(
      (value) => Buffer.from(value, 'base64').length >= minBytes,
      `must decode to at least ${minBytes} bytes`
    )
}

const origin = z.string().superRefine((value, ctx) => {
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

// GitHub's API and OAuth origins are configurable so tests can point at a local fake. Production
// uses https; loopback http is allowed only for the same local-test reason as PUBLIC_BASE_URL.
const githubBaseUrl = z.string().superRefine((value, ctx) => {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    ctx.addIssue({ code: 'custom', message: 'must be an absolute URL' })
    return
  }
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))
  ) {
    ctx.addIssue({ code: 'custom', message: 'must use https (http is allowed on loopback only)' })
  }
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    ctx.addIssue({
      code: 'custom',
      message: 'must be an origin with no path, query or credentials'
    })
  }
})

const EnvSchema = z
  .object({
    PORT: z.coerce.number().int().min(1).max(65_535).default(8080),
    PUBLIC_BASE_URL: origin,
    DATABASE_URL: databaseUrlSchema,
    LOG_LEVEL: z.preprocess(emptyAsUndefined, z.enum(LOG_LEVELS).default('info')),
    // Above CONNECTOR_LIMITS.pollTimeoutMs (70 s): a held poll is woken on shutdown, but the hard
    // deadline must still outlast the longest contract hold.
    SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(75_000),
    SESSION_SIGNING_KEY: base64Key(32),
    SESSION_SIGNING_KEY_ID: z.string().regex(KEY_ID, 'must be 1-64 of [A-Za-z0-9._-]'),
    // An overlapping key keeps tokens signed before a rotation verifiable. Retire it with not_after.
    SESSION_SIGNING_KEY_PREVIOUS: z.preprocess(emptyAsUndefined, base64Key(32).optional()),
    SESSION_SIGNING_KEY_PREVIOUS_ID: z.preprocess(
      emptyAsUndefined,
      z.string().regex(KEY_ID, 'must be 1-64 of [A-Za-z0-9._-]').optional()
    ),
    SESSION_SIGNING_KEY_NOT_AFTER: optionalInstant,
    SESSION_SIGNING_KEY_PREVIOUS_NOT_AFTER: optionalInstant,
    // Identity surface. Single-tenant: one client and one organization per deployment.
    AUTH_ALLOWED_CLIENT_IDS: z.preprocess(
      emptyAsUndefined,
      z.string().default('orca-desktop,kairo-console')
    ),
    AUTH_ORG_ID: z.preprocess(emptyAsUndefined, z.string().min(1).max(128).default('kairo')),
    AUTH_ORG_NAME: z.preprocess(emptyAsUndefined, z.string().min(1).max(128).default('Kairo')),
    // Deployment-wide console data (readiness, rejection counters) has no owning account. An empty
    // list denies it to everyone rather than treating every account as an operator.
    CONSOLE_OPERATOR_ACCOUNT_IDS: z.preprocess(emptyAsUndefined, z.string().default('')),
    // Scheduled rotation keeps parallel page loads on one cookie; 10 minutes bounds a copied cookie.
    CONSOLE_TOKEN_ROTATE_AFTER_MS: z.coerce
      .number()
      .int()
      .min(1_000)
      .max(24 * 60 * 60 * 1000)
      .default(10 * 60 * 1000),
    TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
    // Later phases (identity, GitHub ingress) read these; absent is valid until then.
    TOKEN_ENCRYPTION_KEY: z.preprocess(emptyAsUndefined, base64Key(32).optional()),
    // Public origin for /a/{slug}. Artifact HTML/JS never shares an origin with the identity cookie.
    // Unset disables the artifact surface entirely instead of serving pages from PUBLIC_BASE_URL.
    KAIRO_ARTIFACTS_PUBLIC_URL: z.preprocess(emptyAsUndefined, origin.optional()),
    // Named rw volume mounted where blobs live; the app container is otherwise read-only.
    ARTIFACTS_DIR: z.preprocess(
      emptyAsUndefined,
      z
        .string()
        .min(1)
        .refine((value) => value.startsWith('/'), 'must be an absolute path')
        .default('/var/lib/kairo/artifacts')
    ),
    // Skill sharing is fail-closed: off (the default) mounts none of the routes at all.
    SKILL_SHARING_ENABLED: skillSharingEnabled,
    // Blob and quarantine prefix; defaults to a skills/ directory under the artifacts volume.
    SKILL_STORAGE_ROOT: z.preprocess(emptyAsUndefined, absolutePath.optional()),
    SKILL_MAX_PACKAGES_PER_ACCOUNT: z.coerce.number().int().min(1).max(10_000).default(100),
    SKILL_MAX_BYTES_PER_ACCOUNT: z.coerce
      .number()
      .int()
      .min(1024 * 1024)
      .max(1024 * 1024 * 1024 * 1024)
      .default(1024 * 1024 * 1024),
    GITHUB_APP_ID: z.preprocess(
      emptyAsUndefined,
      z.string().regex(/^\d+$/, 'must be numeric').optional()
    ),
    GITHUB_APP_SLUG: z.preprocess(
      emptyAsUndefined,
      z
        .string()
        .regex(/^[A-Za-z0-9-]{1,100}$/, 'must be an App slug')
        .optional()
    ),
    GITHUB_CLIENT_ID: optionalText,
    GITHUB_CLIENT_SECRET: optionalText,
    GITHUB_WEBHOOK_SECRET: webhookSecret,
    // Pointed at a local fake in tests; github.com in production.
    GITHUB_API_BASE_URL: z.preprocess(
      emptyAsUndefined,
      githubBaseUrl.default('https://api.github.com')
    ),
    GITHUB_OAUTH_BASE_URL: z.preprocess(
      emptyAsUndefined,
      githubBaseUrl.default('https://github.com')
    )
  })
  .superRefine((env, ctx) => {
    if (
      env.SESSION_SIGNING_KEY_PREVIOUS !== undefined &&
      env.SESSION_SIGNING_KEY_PREVIOUS_ID === undefined
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['SESSION_SIGNING_KEY_PREVIOUS_ID'],
        message: 'is required when SESSION_SIGNING_KEY_PREVIOUS is set'
      })
    }
    if (
      env.SESSION_SIGNING_KEY_PREVIOUS_ID !== undefined &&
      env.SESSION_SIGNING_KEY_PREVIOUS === undefined
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['SESSION_SIGNING_KEY_PREVIOUS'],
        message: 'is required when SESSION_SIGNING_KEY_PREVIOUS_ID is set'
      })
    }
    if (
      env.SESSION_SIGNING_KEY_PREVIOUS_ID !== undefined &&
      env.SESSION_SIGNING_KEY_PREVIOUS_ID === env.SESSION_SIGNING_KEY_ID
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['SESSION_SIGNING_KEY_PREVIOUS_ID'],
        message: 'must differ from SESSION_SIGNING_KEY_ID'
      })
    }
    for (const key of [
      'SESSION_SIGNING_KEY_NOT_AFTER',
      'SESSION_SIGNING_KEY_PREVIOUS_NOT_AFTER'
    ] as const) {
      const value = env[key]
      if (value === undefined) {
        continue
      }
      try {
        parseInstant(value)
      } catch (error) {
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: error instanceof Error ? error.message : 'must be an instant'
        })
      }
    }
    // Serving artifact pages from the identity origin would put uploader JS next to the auth cookie.
    if (
      env.KAIRO_ARTIFACTS_PUBLIC_URL !== undefined &&
      new URL(env.KAIRO_ARTIFACTS_PUBLIC_URL).origin === new URL(env.PUBLIC_BASE_URL).origin
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['KAIRO_ARTIFACTS_PUBLIC_URL'],
        message: 'must differ from PUBLIC_BASE_URL'
      })
    }
    // An App without a usable OAuth client or key would fail on the first connect trip instead of at
    // startup, so refuse that combination now. Messages never include the value.
    if (env.GITHUB_APP_ID !== undefined) {
      if (env.GITHUB_CLIENT_ID === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['GITHUB_CLIENT_ID'],
          message: 'is required when GITHUB_APP_ID is set'
        })
      }
      if (env.GITHUB_CLIENT_SECRET === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['GITHUB_CLIENT_SECRET'],
          message: 'is required when GITHUB_APP_ID is set'
        })
      }
    }
  })

export type Config = Readonly<{
  port: number
  publicBaseUrl: string
  databaseUrl: string
  logLevel: LogLevel
  shutdownTimeoutMs: number
  session: Readonly<{
    signingKey: string
    signingKeyId: string
    previousSigningKey: string | undefined
    previousSigningKeyId: string | undefined
    signingKeyNotAfter: number | undefined
    previousSigningKeyNotAfter: number | undefined
  }>
  tokenEncryptionKey: string | undefined
  artifacts: Readonly<{
    publicUrl: string | undefined
    directory: string
  }>
  skills: Readonly<{
    enabled: boolean
    directory: string
    maxPackagesPerAccount: number
    maxBytesPerAccount: number
  }>
  auth: Readonly<{
    allowedClientIds: readonly string[]
    organizationId: string
    organizationName: string
    trustedProxyHops: number
  }>
  console: Readonly<{
    operatorAccountIds: readonly string[]
    tokenRotateAfterMs: number
  }>
  github: Readonly<{
    appId: string | undefined
    appSlug: string | undefined
    clientId: string | undefined
    clientSecret: string | undefined
    webhookSecret: string | undefined
    apiBaseUrl: string
    oauthBaseUrl: string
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

export function isLoopbackOrigin(origin: string): boolean {
  try {
    return LOOPBACK_HOSTS.has(new URL(origin).hostname)
  } catch {
    return false
  }
}

export function parseConfig(env: Record<string, string | undefined>): Config {
  const result = EnvSchema.safeParse(env)
  if (!result.success) {
    throw new ConfigError(formatIssues(result.error.issues, env))
  }
  const e = result.data
  return Object.freeze({
    port: e.PORT,
    publicBaseUrl: new URL(e.PUBLIC_BASE_URL).origin,
    databaseUrl: e.DATABASE_URL,
    logLevel: e.LOG_LEVEL,
    shutdownTimeoutMs: e.SHUTDOWN_TIMEOUT_MS,
    session: Object.freeze({
      signingKey: e.SESSION_SIGNING_KEY,
      signingKeyId: e.SESSION_SIGNING_KEY_ID,
      previousSigningKey: e.SESSION_SIGNING_KEY_PREVIOUS,
      previousSigningKeyId: e.SESSION_SIGNING_KEY_PREVIOUS_ID,
      signingKeyNotAfter:
        e.SESSION_SIGNING_KEY_NOT_AFTER === undefined
          ? undefined
          : parseInstant(e.SESSION_SIGNING_KEY_NOT_AFTER),
      previousSigningKeyNotAfter:
        e.SESSION_SIGNING_KEY_PREVIOUS_NOT_AFTER === undefined
          ? undefined
          : parseInstant(e.SESSION_SIGNING_KEY_PREVIOUS_NOT_AFTER)
    }),
    tokenEncryptionKey: e.TOKEN_ENCRYPTION_KEY,
    artifacts: Object.freeze({
      publicUrl:
        e.KAIRO_ARTIFACTS_PUBLIC_URL === undefined
          ? undefined
          : new URL(e.KAIRO_ARTIFACTS_PUBLIC_URL).origin,
      directory: e.ARTIFACTS_DIR
    }),
    skills: Object.freeze({
      enabled: e.SKILL_SHARING_ENABLED,
      directory: e.SKILL_STORAGE_ROOT ?? `${e.ARTIFACTS_DIR.replace(/\/+$/, '')}/skills`,
      maxPackagesPerAccount: e.SKILL_MAX_PACKAGES_PER_ACCOUNT,
      maxBytesPerAccount: e.SKILL_MAX_BYTES_PER_ACCOUNT
    }),
    auth: Object.freeze({
      allowedClientIds: Object.freeze(
        e.AUTH_ALLOWED_CLIENT_IDS.split(',')
          .map((value) => value.trim())
          .filter((value) => value.length > 0)
      ),
      organizationId: e.AUTH_ORG_ID,
      organizationName: e.AUTH_ORG_NAME,
      trustedProxyHops: e.TRUSTED_PROXY_HOPS
    }),
    console: Object.freeze({
      operatorAccountIds: Object.freeze(
        e.CONSOLE_OPERATOR_ACCOUNT_IDS.split(',')
          .map((value) => value.trim())
          .filter((value) => value.length > 0)
      ),
      tokenRotateAfterMs: e.CONSOLE_TOKEN_ROTATE_AFTER_MS
    }),
    github: Object.freeze({
      appId: e.GITHUB_APP_ID,
      appSlug: e.GITHUB_APP_SLUG,
      clientId: e.GITHUB_CLIENT_ID,
      clientSecret: e.GITHUB_CLIENT_SECRET,
      webhookSecret: e.GITHUB_WEBHOOK_SECRET,
      apiBaseUrl: new URL(e.GITHUB_API_BASE_URL).origin,
      oauthBaseUrl: new URL(e.GITHUB_OAUTH_BASE_URL).origin
    })
  })
}

// The migration runner needs only the database, not the service's secrets.
export function parseDatabaseUrl(env: Record<string, string | undefined>): string {
  const result = z.object({ DATABASE_URL: databaseUrlSchema }).safeParse(env)
  if (!result.success) {
    throw new ConfigError(formatIssues(result.error.issues, env))
  }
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
    artifacts: {
      publicUrl: config.artifacts.publicUrl ?? null,
      directory: config.artifacts.directory
    },
    skills: {
      enabled: config.skills.enabled,
      directory: config.skills.directory,
      maxPackagesPerAccount: config.skills.maxPackagesPerAccount,
      maxBytesPerAccount: config.skills.maxBytesPerAccount
    },
    sessionSigningKeyId: config.session.signingKeyId,
    sessionSigningKeyPreviousId: config.session.previousSigningKeyId ?? null,
    auth: {
      allowedClientIds: config.auth.allowedClientIds,
      organizationId: config.auth.organizationId,
      trustedProxyHops: config.auth.trustedProxyHops
    },
    console: {
      operatorAccountCount: config.console.operatorAccountIds.length
    },
    secrets: {
      DATABASE_URL: presence(config.databaseUrl),
      SESSION_SIGNING_KEY: presence(config.session.signingKey),
      SESSION_SIGNING_KEY_PREVIOUS: presence(config.session.previousSigningKey),
      TOKEN_ENCRYPTION_KEY: presence(config.tokenEncryptionKey),
      GITHUB_CLIENT_SECRET: presence(config.github.clientSecret),
      GITHUB_WEBHOOK_SECRET: presence(config.github.webhookSecret)
    },
    github: {
      appId: config.github.appId ?? null,
      appSlug: config.github.appSlug ?? null,
      clientId: config.github.clientId ?? null,
      apiBaseUrl: config.github.apiBaseUrl,
      oauthBaseUrl: config.github.oauthBaseUrl
    }
  }
}
