import { generateKeyPairSync } from 'node:crypto'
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
    if (error instanceof ConfigError) return error.problems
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
        GITHUB_WEBHOOK_SECRET: 'whsec-value',
        GITHUB_APP_PRIVATE_KEY: 'not-a-pem-private-key-value'
      })
    } catch (error) {
      message = error instanceof Error ? error.message : ''
    }
    expect(message).toContain('PUBLIC_BASE_URL: must use https')
    expect(message).toContain('DATABASE_URL: must be a postgres:// or postgresql:// URL')
    expect(message).toContain('SESSION_SIGNING_KEY: must decode to at least 32 bytes')
    expect(message).toContain('GITHUB_APP_PRIVATE_KEY: must be PEM text')
    for (const secret of [shortKey, DB_PASSWORD, 'not-a-pem-private-key-value', 'whsec-value']) {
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

  it('defaults the identity surface to the single desktop client and organization', () => {
    const config = parseConfig(valid)
    expect(config.auth.allowedClientIds).toEqual(['orca-desktop'])
    expect(config.auth.organizationId).toBe('kairo')
    expect(config.auth.trustedProxyHops).toBe(1)
    expect(config.session.previousSigningKey).toBeUndefined()
  })

  it('allows an explicit zero proxy hop for direct exposure', () => {
    expect(parseConfig({ ...valid, TRUSTED_PROXY_HOPS: '0' }).auth.trustedProxyHops).toBe(0)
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

  it('refuses a private key that does not parse, without echoing it', () => {
    const broken = '-----BEGIN RSA PRIVATE KEY-----\nnot-a-key\n-----END RSA PRIVATE KEY-----'
    const problems = problemsOf({ ...valid, GITHUB_APP_PRIVATE_KEY: broken })
    expect(problems).toContain('GITHUB_APP_PRIVATE_KEY: must be a parseable PEM private key')
    expect(problems.join('\n')).not.toContain('not-a-key')
  })

  it('accepts an RSA App private key and defaults GitHub origins', () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const pem = privateKey.export({ format: 'pem', type: 'pkcs1' }).toString()
    const config = parseConfig({
      ...valid,
      GITHUB_APP_ID: '123456',
      GITHUB_APP_SLUG: 'kairo-connect',
      GITHUB_CLIENT_ID: 'client-id',
      GITHUB_CLIENT_SECRET: 'client-secret',
      GITHUB_APP_PRIVATE_KEY: pem
    })
    expect(config.github.privateKey).toBe(pem)
    expect(config.github.apiBaseUrl).toBe('https://api.github.com')
    expect(config.github.oauthBaseUrl).toBe('https://github.com')
  })
})
