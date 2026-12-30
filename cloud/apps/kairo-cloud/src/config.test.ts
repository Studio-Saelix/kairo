import { describe, expect, it } from 'vitest'
import { ConfigError, describeConfig, parseConfig } from './config.js'

const SIGNING_KEY = Buffer.alloc(32, 7).toString('base64')
const DB_PASSWORD = 's3cret-db-password'

const valid = {
  PUBLIC_BASE_URL: 'https://kairo.example.test',
  DATABASE_URL: `postgres://kairo:${DB_PASSWORD}@db:5432/kairo`,
  SESSION_SIGNING_KEY: SIGNING_KEY,
  SESSION_SIGNING_KEY_ID: 'k1'
}

function problemsOf(env: Record<string, string | undefined>): readonly string[] {
  try {
    parseConfig(env)
  } catch (error) {
    if (error instanceof ConfigError) {
      return error.problems
    }
    throw error
  }
  throw new Error('expected parseConfig to reject')
}

describe('parseConfig', () => {
  it('lists every missing required variable at once', () => {
    expect(problemsOf({})).toEqual([
      'PUBLIC_BASE_URL: is required',
      'DATABASE_URL: is required',
      'SESSION_SIGNING_KEY: is required',
      'SESSION_SIGNING_KEY_ID: is required'
    ])
  })

  it('rejects invalid values without echoing them', () => {
    const shortKey = Buffer.alloc(16, 9).toString('base64')
    const badDatabaseUrl = `mysql://root:${DB_PASSWORD}@db/kairo`
    let message = ''
    try {
      parseConfig({
        ...valid,
        PUBLIC_BASE_URL: 'http://kairo.example.test',
        DATABASE_URL: badDatabaseUrl,
        SESSION_SIGNING_KEY: shortKey,
        GITHUB_WEBHOOK_SECRET: 'whsec-value'
      })
    } catch (error) {
      message = error instanceof Error ? error.message : ''
    }
    expect(message).toContain('PUBLIC_BASE_URL: must use https')
    expect(message).toContain('DATABASE_URL: must be a postgres:// or postgresql:// URL')
    expect(message).toContain('SESSION_SIGNING_KEY: must decode to at least 32 bytes')
    for (const secret of [shortKey, DB_PASSWORD, 'whsec-value']) {
      expect(message).not.toContain(secret)
    }
  })

  it('refuses a webhook secret shorter than 32 bytes', () => {
    expect(problemsOf({ ...valid, GITHUB_WEBHOOK_SECRET: 'short' })).toEqual([
      'GITHUB_WEBHOOK_SECRET: must be at least 32 bytes'
    ])
    expect(
      parseConfig({ ...valid, GITHUB_WEBHOOK_SECRET: 's'.repeat(32) }).github.webhookSecret
    ).toBe('s'.repeat(32))
  })

  it('rejects a signing key that is not base64', () => {
    expect(problemsOf({ ...valid, SESSION_SIGNING_KEY: '!'.repeat(64) })).toEqual([
      'SESSION_SIGNING_KEY: must be standard base64'
    ])
  })

  it('applies defaults and returns a frozen config', () => {
    const config = parseConfig({ ...valid, LOG_LEVEL: '' })
    expect(config.port).toBe(8080)
    expect(config.logLevel).toBe('info')
    expect(config.publicBaseUrl).toBe('https://kairo.example.test')
    expect(config.console.tokenRotateAfterMs).toBe(10 * 60_000)
    expect(Object.isFrozen(config) && Object.isFrozen(config.session)).toBe(true)
  })

  it('allows plain http only on loopback', () => {
    expect(parseConfig({ ...valid, PUBLIC_BASE_URL: 'http://127.0.0.1:8080' }).publicBaseUrl).toBe(
      'http://127.0.0.1:8080'
    )
  })

  it('describes secrets by presence only', () => {
    const described = JSON.stringify(describeConfig(parseConfig(valid)))
    expect(described).not.toContain(SIGNING_KEY)
    expect(described).not.toContain(DB_PASSWORD)
    expect(described).toContain('"SESSION_SIGNING_KEY":"present"')
    expect(described).toContain('"GITHUB_WEBHOOK_SECRET":"absent"')
  })

  it('defaults the identity surface to the desktop and console clients and organization', () => {
    const config = parseConfig(valid)
    expect(config.auth.allowedClientIds).toEqual(['orca-desktop', 'kairo-console'])
    expect(config.auth.organizationId).toBe('kairo')
    expect(config.auth.trustedProxyHops).toBe(0)
    expect(config.session.previousSigningKey).toBeUndefined()
  })

  it('accepts one trusted proxy hop for the deployed stack', () => {
    expect(parseConfig({ ...valid, TRUSTED_PROXY_HOPS: '1' }).auth.trustedProxyHops).toBe(1)
  })

  it('defaults the console operator list to empty and parses a comma-separated one', () => {
    expect(parseConfig(valid).console.operatorAccountIds).toEqual([])
    expect(
      parseConfig({ ...valid, CONSOLE_OPERATOR_ACCOUNT_IDS: ' a , b ,, ' }).console
        .operatorAccountIds
    ).toEqual(['a', 'b'])
  })

  it('refuses a previous key without an id and a malformed retirement instant', () => {
    expect(problemsOf({ ...valid, SESSION_SIGNING_KEY_PREVIOUS: SIGNING_KEY })).toEqual([
      'SESSION_SIGNING_KEY_PREVIOUS_ID: is required when SESSION_SIGNING_KEY_PREVIOUS is set'
    ])
    expect(problemsOf({ ...valid, SESSION_SIGNING_KEY_PREVIOUS_ID: 'k2' })).toEqual([
      'SESSION_SIGNING_KEY_PREVIOUS: is required when SESSION_SIGNING_KEY_PREVIOUS_ID is set'
    ])
    expect(problemsOf({ ...valid, SESSION_SIGNING_KEY_NOT_AFTER: 'not-a-date' })).toEqual([
      'SESSION_SIGNING_KEY_NOT_AFTER: must be epoch milliseconds or an ISO-8601 instant'
    ])
  })

  it('refuses an App without OAuth client credentials', () => {
    const problems = problemsOf({ ...valid, GITHUB_APP_ID: '123456' })
    expect(problems).toContain('GITHUB_CLIENT_ID: is required when GITHUB_APP_ID is set')
    expect(problems).toContain('GITHUB_CLIENT_SECRET: is required when GITHUB_APP_ID is set')
  })

  it('accepts an App with OAuth credentials and defaults the GitHub origins', () => {
    const config = parseConfig({
      ...valid,
      GITHUB_APP_ID: '123456',
      GITHUB_APP_SLUG: 'kairo-connect',
      GITHUB_CLIENT_ID: 'client-id',
      GITHUB_CLIENT_SECRET: 'client-secret'
    })
    expect(config.github.apiBaseUrl).toBe('https://api.github.com')
    expect(config.github.oauthBaseUrl).toBe('https://github.com')
  })

  it('keeps skill sharing off by default under a skills/ prefix of the artifacts volume', () => {
    const config = parseConfig(valid)
    expect(config.skills).toEqual({
      enabled: false,
      directory: '/var/lib/kairo/artifacts/skills',
      maxPackagesPerAccount: 100,
      maxBytesPerAccount: 1024 * 1024 * 1024
    })
    expect(JSON.stringify(describeConfig(config))).toContain('"skills":{"enabled":false')
  })

  it('turns skill sharing on only for an explicit boolean spelling', () => {
    expect(parseConfig({ ...valid, SKILL_SHARING_ENABLED: 'true' }).skills.enabled).toBe(true)
    expect(parseConfig({ ...valid, SKILL_SHARING_ENABLED: '1' }).skills.enabled).toBe(true)
    expect(parseConfig({ ...valid, SKILL_SHARING_ENABLED: 'false' }).skills.enabled).toBe(false)
    expect(problemsOf({ ...valid, SKILL_SHARING_ENABLED: 'yes' })).toEqual([
      'SKILL_SHARING_ENABLED: Invalid option: expected one of "0"|"1"|"true"|"false"'
    ])
  })

  it('accepts a skill storage root and quota overrides', () => {
    const config = parseConfig({
      ...valid,
      SKILL_SHARING_ENABLED: 'true',
      SKILL_STORAGE_ROOT: '/srv/kairo/skills',
      SKILL_MAX_PACKAGES_PER_ACCOUNT: '5',
      SKILL_MAX_BYTES_PER_ACCOUNT: String(64 * 1024 * 1024)
    })
    expect(config.skills).toEqual({
      enabled: true,
      directory: '/srv/kairo/skills',
      maxPackagesPerAccount: 5,
      maxBytesPerAccount: 64 * 1024 * 1024
    })
    expect(problemsOf({ ...valid, SKILL_STORAGE_ROOT: 'relative/path' })).toEqual([
      'SKILL_STORAGE_ROOT: must be an absolute path'
    ])
  })
})
