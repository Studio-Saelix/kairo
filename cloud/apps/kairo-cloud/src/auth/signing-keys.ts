import { createPrivateKey, createPublicKey, randomUUID, type KeyObject } from 'node:crypto'
import { jwtVerify, SignJWT, type JWK } from 'jose'

export const SIGNING_ALGORITHM = 'ES256'
export const ACCESS_AUDIENCE = 'kai-cloud-api'
export const CONNECTOR_AUDIENCE = 'kairo-connector'
export const SESSION_PURPOSE = 'session'
export const CONNECTOR_PURPOSE = 'connector'

export class SigningKeyError extends Error {
  override name = 'SigningKeyError'
}

export type SigningKeyInput = Readonly<{
  kid: string
  material: string
  notAfter?: number
}>

export type SigningKey = Readonly<{
  kid: string
  privateKey: KeyObject
  publicKey: KeyObject
  notAfter?: number
}>

export type SigningKeys = Readonly<{
  current: SigningKey
  all: readonly SigningKey[]
}>

function decodeMaterial(material: string): KeyObject {
  const trimmed = material.trim()
  if (trimmed.includes('-----BEGIN')) {
    try {
      return createPrivateKey({ key: trimmed, format: 'pem' })
    } catch {
      throw new SigningKeyError('signing key PEM could not be parsed')
    }
  }
  let der: Buffer
  try {
    der = Buffer.from(trimmed, 'base64')
  } catch {
    throw new SigningKeyError('signing key must be base64 or PEM')
  }
  try {
    return createPrivateKey({ key: der, format: 'der', type: 'pkcs8' })
  } catch {
    throw new SigningKeyError('signing key base64 is not PKCS8 DER')
  }
}

function toSigningKey(input: SigningKeyInput): SigningKey {
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(input.kid)) {
    throw new SigningKeyError('signing key id must be 1-64 of [A-Za-z0-9._-]')
  }
  const privateKey = decodeMaterial(input.material)
  if (
    privateKey.asymmetricKeyType !== 'ec' ||
    privateKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1'
  ) {
    throw new SigningKeyError(`signing key ${input.kid} must be an EC P-256 private key`)
  }
  return {
    kid: input.kid,
    privateKey,
    publicKey: createPublicKey(privateKey),
    ...(input.notAfter === undefined ? {} : { notAfter: input.notAfter })
  }
}

function materialFingerprint(key: SigningKey): string {
  const jwk = key.publicKey.export({ format: 'jwk' }) as { x?: string; y?: string }
  return `${jwk.x ?? ''}.${jwk.y ?? ''}`
}

// Refuses malformed material and a duplicate kid mapped to different key material; the caller
// treats either as a boot failure (architecture.md §9).
export function loadSigningKeys(
  current: SigningKeyInput,
  previous: SigningKeyInput | undefined,
  now: number = Date.now()
): SigningKeys {
  const currentKey = toSigningKey(current)
  if (currentKey.notAfter !== undefined && currentKey.notAfter <= now) {
    throw new SigningKeyError(
      `current signing key ${currentKey.kid} is already retired (not_after has passed)`
    )
  }
  const all: SigningKey[] = [currentKey]
  if (previous) {
    const previousKey = toSigningKey(previous)
    if (previousKey.kid === currentKey.kid) {
      // The same id may only collapse when it names the same material; a reused id with new
      // material would make cached JWKS entries resolve to the wrong key.
      if (materialFingerprint(previousKey) !== materialFingerprint(currentKey)) {
        throw new SigningKeyError(
          `duplicate signing key id ${previousKey.kid} has different material`
        )
      }
    } else {
      all.push(previousKey)
    }
  }
  return { current: currentKey, all: Object.freeze(all) }
}

// Only keys whose not_after has not passed are published; a retired key is never served again.
export function publicJwks(keys: SigningKeys, now: number = Date.now()): { keys: JWK[] } {
  return {
    keys: keys.all
      .filter((key) => key.notAfter === undefined || key.notAfter > now)
      .map((key) => {
        const jwk = key.publicKey.export({ format: 'jwk' }) as JWK
        return { ...jwk, kid: key.kid, alg: SIGNING_ALGORITHM, use: 'sig' }
      })
  }
}

export type SignOptions = Readonly<{
  audience: string
  purpose: string
  subject: string
  issuer: string
  expiresInSeconds: number
  extraClaims?: Record<string, unknown>
  now?: number
}>

export async function signJwt(
  keys: SigningKeys,
  options: SignOptions
): Promise<{ token: string; expiresAt: number; jti: string }> {
  const now = options.now ?? Date.now()
  // A retired key is no longer published or accepted, so signing with it would mint a token that
  // every verifier rejects. Fail loudly instead of waiting for the next restart check.
  if (keys.current.notAfter !== undefined && keys.current.notAfter <= now) {
    throw new SigningKeyError(
      `current signing key ${keys.current.kid} is retired (not_after has passed); rotating a key ` +
        'requires promoting a live current key and setting not_after only on the previous key'
    )
  }
  const issuedAt = Math.floor(now / 1000)
  const expiresAt = issuedAt + options.expiresInSeconds
  const jti = randomUUID()
  const token = await new SignJWT({ ...options.extraClaims, purpose: options.purpose })
    .setProtectedHeader({ alg: SIGNING_ALGORITHM, kid: keys.current.kid, typ: 'JWT' })
    .setIssuer(options.issuer)
    .setAudience(options.audience)
    .setSubject(options.subject)
    .setJti(jti)
    .setIssuedAt(issuedAt)
    .setExpirationTime(expiresAt)
    .sign(keys.current.privateKey)
  return { token, expiresAt: expiresAt * 1000, jti }
}

export type VerifiedJwt = Readonly<{ sub: string; jti: string; mid: string | undefined }>

export class JwtVerificationError extends Error {
  override name = 'JwtVerificationError'
}

// Pins ES256 and the kid, so an attacker cannot talk us into a different algorithm or key.
export async function verifyJwt(
  keys: SigningKeys,
  token: string,
  options: { audience: string; purpose: string; issuer: string; now?: number }
): Promise<VerifiedJwt> {
  const now = options.now ?? Date.now()
  // A retired key is never accepted, even if its private material still signs a valid JWT.
  const byKid = new Map(
    keys.all
      .filter((key) => key.notAfter === undefined || key.notAfter > now)
      .map((key) => [key.kid, key])
  )
  let payload: Record<string, unknown>
  try {
    const result = await jwtVerify(
      token,
      (header) => {
        const key = typeof header.kid === 'string' ? byKid.get(header.kid) : undefined
        if (!key || header.alg !== SIGNING_ALGORITHM) {
          throw new JwtVerificationError('unknown key or algorithm')
        }
        return key.publicKey
      },
      {
        algorithms: [SIGNING_ALGORITHM],
        issuer: options.issuer,
        audience: options.audience,
        clockTolerance: 0,
        currentDate: new Date(now)
      }
    )
    payload = result.payload as Record<string, unknown>
  } catch {
    throw new JwtVerificationError('token rejected')
  }
  if (payload.purpose !== options.purpose) {
    throw new JwtVerificationError('wrong purpose')
  }
  if (typeof payload.sub !== 'string' || payload.sub.length === 0) {
    throw new JwtVerificationError('missing subject')
  }
  if (typeof payload.jti !== 'string' || payload.jti.length === 0) {
    throw new JwtVerificationError('missing jti')
  }
  return {
    sub: payload.sub,
    jti: payload.jti,
    mid: typeof payload.mid === 'string' ? payload.mid : undefined
  }
}
