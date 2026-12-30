import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { hashPassword, parsePasswordHash, verifyPassword } from './password.js'
import {
  base32Decode,
  base32Encode,
  generateTotpSecret,
  totpAt,
  verifyTotp,
  verifyTotpStep
} from './totp.js'
import { decodeEncryptionKey, openSecretText, sealSecret } from './secret-box.js'
import { FailureBackoff, Semaphore, SemaphoreBusyError } from './rate-limit.js'
import {
  ACCESS_AUDIENCE,
  JwtVerificationError,
  SESSION_PURPOSE,
  SigningKeyError,
  loadSigningKeys,
  publicJwks,
  signJwt,
  verifyJwt,
  type SigningKey
} from './signing-keys.js'

function p256(): string {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  return privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')
}

describe('password hashing', () => {
  it('verifies the right password and rejects a wrong one', async () => {
    const stored = await hashPassword('correct horse battery staple')
    expect(stored.startsWith('scrypt$32768$8$1$64$')).toBe(true)
    expect(await verifyPassword('correct horse battery staple', stored)).toBe(true)
    expect(await verifyPassword('correct horse battery staple!', stored)).toBe(false)
  })

  it('treats a malformed stored hash as a failed verification', async () => {
    expect(await verifyPassword('anything', 'not-a-hash')).toBe(false)
    expect(parsePasswordHash('scrypt$x$8$1$64$AA$AA')).toBeNull()
  })
})

describe('TOTP', () => {
  // RFC 6238 appendix B, SHA-1, secret "12345678901234567890".
  const secret = base32Encode(Buffer.from('12345678901234567890'))

  it('matches the RFC vector at a 30 s step', () => {
    expect(totpAt(secret, 59_000)).toBe('287082')
  })

  it('accepts one step either side and rejects two', () => {
    expect(verifyTotp(secret, totpAt(secret, 59_000) as string, 59_000)).toBe(true)
    expect(verifyTotp(secret, totpAt(secret, 59_000) as string, 29_000)).toBe(true)
    expect(verifyTotp(secret, totpAt(secret, 59_000) as string, 149_000)).toBe(false)
    expect(verifyTotp(secret, '0000000', 59_000)).toBe(false)
  })

  it('reports the matched step so a spent step can be refused', () => {
    const step = verifyTotpStep(secret, totpAt(secret, 59_000) as string, 59_000)
    expect(step).toBe(1)
    expect(verifyTotpStep(secret, '000000', 59_000)).toBeNull()
  })

  it('generates a base32 secret that decodes to 20 bytes', () => {
    const generated = generateTotpSecret()
    expect(base32Decode(generated)?.length).toBe(20)
    expect(generated).toMatch(/^[A-Z2-7]+$/)
  })
})

describe('secret box', () => {
  it('round-trips with the configured key and rejects a tampered or foreign key', () => {
    const key = randomBytes(32)
    const sealed = sealSecret(key, 'TOTP-SECRET-VALUE')
    expect(openSecretText(key, sealed)).toBe('TOTP-SECRET-VALUE')
    const tampered = Buffer.from(sealed)
    const last = tampered.length - 1
    tampered[last] = tampered.readUInt8(last) ^ 1
    expect(() => openSecretText(key, tampered)).toThrow()
    expect(() => openSecretText(randomBytes(32), sealed)).toThrow()
    expect(() => decodeEncryptionKey(Buffer.alloc(16).toString('base64'))).toThrow()
  })
})

describe('failure backoff', () => {
  it('blocks after the threshold, doubles, and forgets on success', () => {
    let clock = 1_000
    const backoff = new FailureBackoff({
      threshold: 3,
      baseDelayMs: 1_000,
      maxDelayMs: 8_000,
      now: () => clock
    })
    backoff.recordFailure('a')
    backoff.recordFailure('a')
    expect(backoff.retryAfterMs('a')).toBe(0)
    backoff.recordFailure('a')
    expect(backoff.retryAfterMs('a')).toBe(1_000)
    clock += 1_000
    expect(backoff.retryAfterMs('a')).toBe(0)
    backoff.recordFailure('a')
    expect(backoff.retryAfterMs('a')).toBe(2_000)
    backoff.recordSuccess('a')
    expect(backoff.retryAfterMs('a')).toBe(0)
    backoff.recordSuccess('never-seen')
    expect(backoff.retryAfterMs('never-seen')).toBe(0)
  })
})

describe('scrypt semaphore', () => {
  it('rejects when the waiter queue is full', async () => {
    const gate = new Semaphore(1, { maxQueue: 1, timeoutMs: 1_000 })
    let release!: () => void
    const active = gate.run(() => new Promise<void>((resolve) => (release = resolve)))
    const queued = gate.run(async () => {})
    await expect(gate.run(async () => {})).rejects.toBeInstanceOf(SemaphoreBusyError)
    release()
    await active
    await queued
  })

  it('times out a waiter that never gets a slot', async () => {
    const gate = new Semaphore(1, { maxQueue: 4, timeoutMs: 5 })
    let release!: () => void
    const active = gate.run(() => new Promise<void>((resolve) => (release = resolve)))
    await expect(gate.run(async () => {})).rejects.toBeInstanceOf(SemaphoreBusyError)
    release()
    await active
  })
})

describe('JWTs and JWKS', () => {
  const now = Date.now()
  const keys = loadSigningKeys({ kid: 'k1', material: p256() }, undefined, now)

  it('signs an access token the verifier accepts', async () => {
    const { token } = await signJwt(keys, {
      audience: ACCESS_AUDIENCE,
      purpose: SESSION_PURPOSE,
      subject: 'account-1',
      issuer: 'https://kairo.test',
      expiresInSeconds: 900,
      now
    })
    const verified = await verifyJwt(keys, token, {
      audience: ACCESS_AUDIENCE,
      purpose: SESSION_PURPOSE,
      issuer: 'https://kairo.test'
    })
    expect(verified.sub).toBe('account-1')
    expect(verified.jti).toBeTruthy()
  })

  it('rejects a wrong audience, purpose, issuer, expired token and unknown kid', async () => {
    const base = {
      audience: ACCESS_AUDIENCE,
      purpose: SESSION_PURPOSE,
      subject: 'account-1',
      issuer: 'https://kairo.test',
      expiresInSeconds: 900,
      now
    }
    const wrongAudience = await signJwt(keys, { ...base, audience: 'kairo-connector' })
    const wrongPurpose = await signJwt(keys, { ...base, purpose: 'connector' })
    const wrongIssuer = await signJwt(keys, { ...base, issuer: 'https://evil.test' })
    const expired = await signJwt(keys, { ...base, now: now - 3_600_000 })
    const foreign = loadSigningKeys({ kid: 'foreign', material: p256() }, undefined, now)
    const unknownKid = await signJwt(foreign, base)
    for (const token of [
      wrongAudience.token,
      wrongPurpose.token,
      wrongIssuer.token,
      expired.token,
      unknownKid.token
    ]) {
      await expect(
        verifyJwt(keys, token, {
          audience: ACCESS_AUDIENCE,
          purpose: SESSION_PURPOSE,
          issuer: 'https://kairo.test'
        })
      ).rejects.toBeInstanceOf(JwtVerificationError)
    }
  })

  it('serves both keys during rotation and stops serving a retired one', () => {
    const previousMaterial = p256()
    const rotation = loadSigningKeys(
      { kid: 'new', material: p256() },
      { kid: 'old', material: previousMaterial, notAfter: now + 60_000 },
      now
    )
    expect(
      publicJwks(rotation, now)
        .keys.map((key) => key.kid)
        .sort()
    ).toEqual(['new', 'old'])
    expect(publicJwks(rotation, now + 120_000).keys.map((key) => key.kid)).toEqual(['new'])
  })

  it('rejects a token signed by a key past its not_after', async () => {
    const material = p256()
    const rotation = loadSigningKeys(
      { kid: 'new', material: p256() },
      { kid: 'old', material, notAfter: now + 60_000 },
      now
    )
    const oldKey = rotation.all.find((key) => key.kid === 'old') as SigningKey
    const signed = await signJwt(
      { current: oldKey, all: rotation.all },
      {
        audience: ACCESS_AUDIENCE,
        purpose: SESSION_PURPOSE,
        subject: 'account-1',
        issuer: 'https://kairo.test',
        expiresInSeconds: 900,
        now
      }
    )
    await expect(
      verifyJwt(rotation, signed.token, {
        audience: ACCESS_AUDIENCE,
        purpose: SESSION_PURPOSE,
        issuer: 'https://kairo.test',
        now: now + 120_000
      })
    ).rejects.toBeInstanceOf(JwtVerificationError)
  })

  it('refuses a duplicate kid with different material and malformed key material', () => {
    expect(() =>
      loadSigningKeys({ kid: 'same', material: p256() }, { kid: 'same', material: p256() }, now)
    ).toThrow(/duplicate signing key id/)
    expect(() =>
      loadSigningKeys({ kid: 'bad', material: Buffer.alloc(40).toString('base64') }, undefined, now)
    ).toThrow(/PKCS8|EC P-256/)
  })

  it('refuses to sign once the current key passes not_after', async () => {
    const retiring = loadSigningKeys(
      { kid: 'current', material: p256(), notAfter: now + 1_000 },
      undefined,
      now
    )
    const options = {
      audience: ACCESS_AUDIENCE,
      purpose: SESSION_PURPOSE,
      subject: 'account-1',
      issuer: 'https://kairo.test',
      expiresInSeconds: 900
    }
    await expect(signJwt(retiring, { ...options, now: now + 2_000 })).rejects.toBeInstanceOf(
      SigningKeyError
    )
  })
})
