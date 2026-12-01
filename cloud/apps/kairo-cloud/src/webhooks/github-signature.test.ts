import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { verifyGitHubSignature } from './github-signature.js'

const SECRET = 'kairo-test-webhook-secret'
const BODY = Buffer.from('{"action":"opened","installation":{"id":42}}')

const signatureOf = (body: Buffer, secret = SECRET): string =>
  `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`

describe('GitHub webhook signature', () => {
  it('accepts the HMAC of the raw body', () => {
    expect(verifyGitHubSignature(SECRET, BODY, signatureOf(BODY))).toBe(true)
  })

  it('refuses a different body, secret or header shape', () => {
    expect(verifyGitHubSignature(SECRET, Buffer.from('{"action":"closed"}'), signatureOf(BODY))).toBe(
      false
    )
    expect(verifyGitHubSignature(SECRET, BODY, signatureOf(BODY, 'another-secret'))).toBe(false)
    expect(verifyGitHubSignature(SECRET, BODY, signatureOf(BODY).toUpperCase())).toBe(true)
    expect(verifyGitHubSignature(SECRET, BODY, `sha1=${signatureOf(BODY).slice(7)}`)).toBe(false)
    expect(verifyGitHubSignature(SECRET, BODY, signatureOf(BODY).slice(7))).toBe(false)
  })

  it('refuses an absent signature', () => {
    expect(verifyGitHubSignature(SECRET, BODY, undefined)).toBe(false)
    expect(verifyGitHubSignature(SECRET, BODY, '')).toBe(false)
  })
})
