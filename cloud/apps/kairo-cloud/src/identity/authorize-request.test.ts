import { describe, expect, it } from 'vitest'
import { parseConfig } from '../config.js'
import { parseAuthorizeRequest } from './authorize-request.js'

const DB_USER = 'kairo'
const DB_PASSWORD = 'dev'

const config = parseConfig({
  PUBLIC_BASE_URL: 'https://kairo.example.test',
  DATABASE_URL: `postgres://${DB_USER}:${DB_PASSWORD}@db:5432/kairo`,
  SESSION_SIGNING_KEY: Buffer.alloc(32, 3).toString('base64'),
  SESSION_SIGNING_KEY_ID: 'k1'
})

const base: Record<string, string> = {
  client_id: 'orca-desktop',
  response_type: 'code',
  redirect_uri: 'http://127.0.0.1:49152/auth/callback',
  scope: 'openid profile email offline_access',
  nonce: 'nonce-value',
  state: 'state-value',
  code_challenge: 'A'.repeat(43),
  code_challenge_method: 'S256',
  local_profile_id: 'profile-1'
}

describe('authorize request validation', () => {
  it('accepts the desktop request without the paired-host fields', () => {
    const parsed = parseAuthorizeRequest(base, config)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.value.clientId).toBe('orca-desktop')
      expect(parsed.value.machineLabel).toBeUndefined()
    }
  })

  it('accepts the optional paired-host fields when present', () => {
    const parsed = parseAuthorizeRequest(
      { ...base, machine_label: 'Mac Studio', machine_platform: 'darwin', sign_in_from: 'phone' },
      config
    )
    expect(parsed.ok).toBe(true)
  })

  it('rejects a foreign redirect, a foreign client, a plain challenge and unknown scopes', () => {
    expect(
      parseAuthorizeRequest({ ...base, redirect_uri: 'https://evil.test/auth/callback' }, config).ok
    ).toBe(false)
    expect(
      parseAuthorizeRequest(
        { ...base, redirect_uri: 'http://localhost:49152/auth/callback' },
        config
      ).ok
    ).toBe(false)
    expect(
      parseAuthorizeRequest({ ...base, redirect_uri: 'http://127.0.0.1:0/auth/callback' }, config)
        .ok
    ).toBe(false)
    expect(parseAuthorizeRequest({ ...base, client_id: 'other' }, config).ok).toBe(false)
    expect(parseAuthorizeRequest({ ...base, code_challenge_method: 'plain' }, config).ok).toBe(
      false
    )
    expect(parseAuthorizeRequest({ ...base, scope: 'openid admin' }, config).ok).toBe(false)
  })

  it('rejects a duplicated parameter rather than guessing which one won', () => {
    const params = new URLSearchParams(base)
    params.append('state', 'second-state')
    expect(parseAuthorizeRequest(params, config).ok).toBe(false)
  })
})
