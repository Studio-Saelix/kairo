import { createPublicKey, verify } from 'node:crypto'

// The exact transcript the desktop signs (`src/main/connector-cloud/connector-host-key.ts:121`).
export const HOST_PROOF_CONTEXT = 'orca-connector-host-proof/v1'
export const HOST_PROOF_WINDOW_MS = 120_000

const BASE64URL = /^[A-Za-z0-9_-]+$/

export type HostProof = Readonly<{
  publicKey: string
  signedAt: number
  nonce: string
  signature: string
  reset?: true
}>

export type HostProofClaims = Readonly<{
  userId: string
  machineId: string
  publicKey: string
  signedAt: number
  nonce: string
  mode: 'mint' | 'reset'
}>

export type HostProofResult =
  | { ok: true }
  | { ok: false; reason: 'host_proof_invalid' }
  | { ok: false; reason: 'host_proof_stale'; serverTime: number }

export function hostProofMessage(claims: HostProofClaims): string {
  return [
    HOST_PROOF_CONTEXT,
    claims.userId,
    claims.machineId,
    claims.publicKey,
    String(claims.signedAt),
    claims.nonce,
    claims.mode
  ].join('\n')
}

function decodeBase64Url(value: string, expectedBytes: number): Buffer | null {
  if (!BASE64URL.test(value)) {
    return null
  }
  const decoded = Buffer.from(value, 'base64url')
  return decoded.length === expectedBytes ? decoded : null
}

export function isHostProof(value: unknown): value is HostProof {
  if (!value || typeof value !== 'object') {
    return false
  }
  const record = value as Record<string, unknown>
  if (typeof record.publicKey !== 'string' || typeof record.signature !== 'string') {
    return false
  }
  if (typeof record.nonce !== 'string' || typeof record.signedAt !== 'number') {
    return false
  }
  if (record.reset !== undefined && record.reset !== true) {
    return false
  }
  if (!Number.isSafeInteger(record.signedAt)) {
    return false
  }
  if (record.nonce.length < 8 || record.nonce.length > 128) {
    return false
  }
  return (
    decodeBase64Url(record.publicKey, 32) !== null && decodeBase64Url(record.signature, 64) !== null
  )
}

// Signature first, then the clock window, so a stale answer never masks a forged proof and the
// client can learn the server offset from `serverTime` (connector-token-mint.ts:196-203).
export function verifyHostProof(
  proof: HostProof,
  expected: Readonly<{ userId: string; machineId: string }>,
  now: number = Date.now()
): HostProofResult {
  const publicKeyBytes = decodeBase64Url(proof.publicKey, 32)
  const signature = decodeBase64Url(proof.signature, 64)
  if (!publicKeyBytes || !signature) {
    return { ok: false, reason: 'host_proof_invalid' }
  }

  const message = hostProofMessage({
    userId: expected.userId,
    machineId: expected.machineId,
    publicKey: proof.publicKey,
    signedAt: proof.signedAt,
    nonce: proof.nonce,
    mode: proof.reset === true ? 'reset' : 'mint'
  })

  let valid: boolean
  try {
    const publicKey = createPublicKey({
      key: { kty: 'OKP', crv: 'Ed25519', x: proof.publicKey },
      format: 'jwk'
    })
    valid = verify(null, Buffer.from(message, 'utf8'), publicKey, signature)
  } catch {
    valid = false
  }
  if (!valid) {
    return { ok: false, reason: 'host_proof_invalid' }
  }

  if (Math.abs(now - proof.signedAt) > HOST_PROOF_WINDOW_MS) {
    return { ok: false, reason: 'host_proof_stale', serverTime: now }
  }
  return { ok: true }
}
