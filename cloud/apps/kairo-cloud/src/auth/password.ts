import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

const scryptAsync = promisify(scrypt) as (
  password: string | Buffer,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number },
  callback: (error: Error | null, derived: Buffer) => void
) => void

// architecture.md §4: N=2^15, r=8, p=1 is a 32 MiB hash; maxmem leaves room for the working set.
export const SCRYPT_PARAMS = Object.freeze({
  N: 2 ** 15,
  r: 8,
  p: 1,
  keylen: 64,
  maxmem: 128 * 1024 * 1024
})

type ScryptParams = Readonly<{
  N: number
  r: number
  p: number
  keylen: number
  maxmem: number
}>

const SALT_BYTES = 16

function derive(password: string, salt: Buffer, params: ScryptParams): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptAsync(
      password,
      salt,
      params.keylen,
      { N: params.N, r: params.r, p: params.p, maxmem: params.maxmem },
      (error, derived) => (error ? reject(error) : resolve(derived))
    )
  })
}

export type PasswordHash = Readonly<{
  format: string
  params: { N: number; r: number; p: number; keylen: number }
  salt: Buffer
  hash: Buffer
}>

// Self-describing so parameters can change without invalidating stored hashes.
export function serializePasswordHash(salt: Buffer, hash: Buffer): string {
  return `scrypt$${SCRYPT_PARAMS.N}$${SCRYPT_PARAMS.r}$${SCRYPT_PARAMS.p}$${SCRYPT_PARAMS.keylen}$${salt.toString('base64')}$${hash.toString('base64')}`
}

export function parsePasswordHash(stored: string): PasswordHash | null {
  const [format, N, r, p, keylen, salt, hash] = stored.split('$')
  if (format !== 'scrypt' || !salt || !hash) {
    return null
  }
  const params = { N: Number(N), r: Number(r), p: Number(p), keylen: Number(keylen) }
  if (![params.N, params.r, params.p, params.keylen].every(Number.isSafeInteger)) {
    return null
  }
  return {
    format,
    params,
    salt: Buffer.from(salt, 'base64'),
    hash: Buffer.from(hash, 'base64')
  }
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES)
  return serializePasswordHash(salt, await derive(password, salt, SCRYPT_PARAMS))
}

// Constant-time over equal-length digests; a malformed stored hash is a failed verification.
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parsed = parsePasswordHash(stored)
  if (!parsed) {
    return false
  }
  const derived = await derive(password, parsed.salt, {
    N: parsed.params.N,
    r: parsed.params.r,
    p: parsed.params.p,
    keylen: parsed.params.keylen,
    maxmem: SCRYPT_PARAMS.maxmem
  })
  return derived.length === parsed.hash.length && timingSafeEqual(derived, parsed.hash)
}
