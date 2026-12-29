import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { SKILL_LIMITS } from './skill-limits.js'

// Two independent HMAC keys derived from the deployment signing material: no second secret to
// configure, and a policy token can never be replayed as a grant.
export type SkillSigningSecrets = Readonly<{ policy: Buffer; grant: Buffer }>

const ID = /^[A-Za-z0-9_-]{1,128}$/
const SHA256 = /^[a-f0-9]{64}$/
const STORAGE_KEY = /^blobs\/[a-f0-9]{2}\/[a-f0-9]{64}\.tar\.gz$/

export function deriveSkillSecrets(signingMaterial: string): SkillSigningSecrets {
  const derive = (purpose: string): Buffer =>
    createHash('sha256').update(`kairo-skill-${purpose}/v1\n${signingMaterial}`).digest()
  return Object.freeze({ policy: derive('policy'), grant: derive('grant') })
}

function mac(secret: Buffer, payload: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url')
}

function sign(secret: Buffer, payload: Record<string, unknown>): string {
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  return `${body}.${mac(secret, body)}`
}

function verify(secret: Buffer, token: string | undefined): Record<string, unknown> | null {
  if (!token || token.length > 4096) {
    return null
  }
  const separator = token.indexOf('.')
  if (separator <= 0) {
    return null
  }
  const body = token.slice(0, separator)
  const presented = Buffer.from(token.slice(separator + 1), 'utf8')
  const expected = Buffer.from(mac(secret, body), 'utf8')
  if (presented.length !== expected.length || !timingSafeEqual(presented, expected)) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function instant(value: unknown, now: number, ttlMs: number): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value > now && value <= now + ttlMs
  )
}

export type SkillPolicyClaims = Readonly<{
  uploadId: string
  accountId: string
  expectedSha256: string
  expectedBytes: number
  expiresAt: number
}>

export function signSkillPolicy(secrets: SkillSigningSecrets, input: SkillPolicyClaims): string {
  return sign(secrets.policy, {
    v: 1,
    u: input.uploadId,
    a: input.accountId,
    s: input.expectedSha256,
    b: input.expectedBytes,
    e: input.expiresAt
  })
}

export function verifySkillPolicy(
  secrets: SkillSigningSecrets,
  token: string | undefined,
  now: number = Date.now()
): SkillPolicyClaims | null {
  const claims = verify(secrets.policy, token)
  if (
    !claims ||
    claims.v !== 1 ||
    typeof claims.u !== 'string' ||
    !ID.test(claims.u) ||
    typeof claims.a !== 'string' ||
    !ID.test(claims.a) ||
    typeof claims.s !== 'string' ||
    !SHA256.test(claims.s) ||
    typeof claims.b !== 'number' ||
    !Number.isSafeInteger(claims.b) ||
    claims.b < 1 ||
    claims.b > SKILL_LIMITS.maxCompressedBytes ||
    !instant(claims.e, now, SKILL_LIMITS.policyTtlMs)
  ) {
    return null
  }
  return {
    uploadId: claims.u,
    accountId: claims.a,
    expectedSha256: claims.s,
    expectedBytes: claims.b,
    expiresAt: claims.e
  }
}

export type SkillGrantClaims = Readonly<{
  versionId: string
  storageKey: string
  generation: string
  expiresAt: number
}>

// Generation is the archive digest, so a later rewrite of the key can never swap the bytes under a
// pinned version: the stored blob is content-addressed by exactly this value.
export function signSkillGrant(secrets: SkillSigningSecrets, input: SkillGrantClaims): string {
  return sign(secrets.grant, {
    v: 1,
    i: input.versionId,
    k: input.storageKey,
    g: input.generation,
    e: input.expiresAt
  })
}

export function verifySkillGrant(
  secrets: SkillSigningSecrets,
  token: string | undefined,
  now: number = Date.now()
): SkillGrantClaims | null {
  const claims = verify(secrets.grant, token)
  if (
    !claims ||
    claims.v !== 1 ||
    typeof claims.i !== 'string' ||
    !ID.test(claims.i) ||
    typeof claims.k !== 'string' ||
    !STORAGE_KEY.test(claims.k) ||
    typeof claims.g !== 'string' ||
    !SHA256.test(claims.g) ||
    !instant(claims.e, now, SKILL_LIMITS.grantTtlMs)
  ) {
    return null
  }
  return { versionId: claims.i, storageKey: claims.k, generation: claims.g, expiresAt: claims.e }
}
