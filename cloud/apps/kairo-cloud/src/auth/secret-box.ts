import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

const IV_BYTES = 12
const TAG_BYTES = 16
const ALGORITHM = 'aes-256-gcm'

export class SecretBoxError extends Error {
  override name = 'SecretBoxError'
}

// Base64 of exactly 32 bytes, as TOKEN_ENCRYPTION_KEY is validated.
export function decodeEncryptionKey(encoded: string): Buffer {
  const key = Buffer.from(encoded, 'base64')
  if (key.length !== 32) {
    throw new SecretBoxError('TOKEN_ENCRYPTION_KEY must decode to 32 bytes')
  }
  return key
}

// Layout: iv(12) | tag(16) | ciphertext. The key never leaves the process.
export function sealSecret(key: Buffer, plaintext: string | Buffer): Buffer {
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv(ALGORITHM, key, iv)
  const body = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(plaintext, 'utf8')
  const ciphertext = Buffer.concat([cipher.update(body), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext])
}

export function openSecret(key: Buffer, sealed: Buffer): Buffer {
  if (sealed.length < IV_BYTES + TAG_BYTES) {
    throw new SecretBoxError('sealed value is truncated')
  }
  const iv = sealed.subarray(0, IV_BYTES)
  const tag = sealed.subarray(IV_BYTES, IV_BYTES + TAG_BYTES)
  const ciphertext = sealed.subarray(IV_BYTES + TAG_BYTES)
  const decipher = createDecipheriv(ALGORITHM, key, iv)
  decipher.setAuthTag(tag)
  try {
    return Buffer.concat([decipher.update(ciphertext), decipher.final()])
  } catch {
    throw new SecretBoxError('sealed value failed authentication')
  }
}

export function openSecretText(key: Buffer, sealed: Buffer): string {
  return openSecret(key, sealed).toString('utf8')
}
