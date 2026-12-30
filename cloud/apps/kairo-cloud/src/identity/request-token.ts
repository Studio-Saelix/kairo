import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

const MAX_LIFETIME_MS = 20 * 60_000

export function derivePageSecret(signingMaterial: string): Buffer {
  // Independent of the JWT private key's use as a key, but not a second secret to configure.
  return createHash('sha256').update(`kairo-auth-page/v1\n${signingMaterial}`).digest()
}

function signature(secret: Buffer, fields: string, expiresAt: number): string {
  return createHmac('sha256', secret).update(`${fields}\n${expiresAt}`).digest('base64url')
}

export function createRequestToken(secret: Buffer, fields: string, expiresAt: number): string {
  return `${expiresAt}.${signature(secret, fields, expiresAt)}`
}

// The token binds the rendered request to the posted one; it never completes a flow on its own.
export function verifyRequestToken(
  secret: Buffer,
  token: string | undefined,
  fields: string,
  now: number = Date.now()
): boolean {
  if (!token) {
    return false
  }
  const separator = token.indexOf('.')
  if (separator <= 0) {
    return false
  }
  const expiresAt = Number(token.slice(0, separator))
  if (!Number.isSafeInteger(expiresAt)) {
    return false
  }
  if (expiresAt < now || expiresAt > now + MAX_LIFETIME_MS) {
    return false
  }
  const presented = Buffer.from(token.slice(separator + 1), 'utf8')
  const expected = Buffer.from(signature(secret, fields, expiresAt), 'utf8')
  return presented.length === expected.length && timingSafeEqual(presented, expected)
}
