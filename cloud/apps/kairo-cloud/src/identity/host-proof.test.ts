import { generateKeyPairSync, sign } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { hostProofMessage, isHostProof, verifyHostProof, type HostProof } from './host-proof.js'

function hostKey(): {
  privateKey: ReturnType<typeof generateKeyPairSync>['privateKey']
  x: string
} {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const jwk = publicKey.export({ format: 'jwk' }) as { x: string }
  return { privateKey, x: jwk.x }
}

function proof(
  privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'],
  x: string,
  claims: {
    userId: string
    machineId: string
    signedAt: number
    nonce: string
    mode?: 'mint' | 'reset'
  }
): HostProof {
  const mode = claims.mode ?? 'mint'
  const signature = sign(
    null,
    Buffer.from(
      hostProofMessage({
        userId: claims.userId,
        machineId: claims.machineId,
        publicKey: x,
        signedAt: claims.signedAt,
        nonce: claims.nonce,
        mode
      })
    ),
    privateKey
  ).toString('base64url')
  return {
    publicKey: x,
    signedAt: claims.signedAt,
    nonce: claims.nonce,
    signature,
    ...(mode === 'reset' ? { reset: true as const } : {})
  }
}

const now = 1_900_000_000_000
const expected = { userId: 'user-1', machineId: 'machine-1' }

describe('connector host proof', () => {
  it('accepts a proof signed over the client transcript', () => {
    const key = hostKey()
    const value = proof(key.privateKey, key.x, { ...expected, signedAt: now, nonce: 'nonce-1234' })
    expect(isHostProof(value)).toBe(true)
    expect(verifyHostProof(value, expected, now)).toEqual({ ok: true })
  })

  it('rejects a proof for another account or machine', () => {
    const key = hostKey()
    const value = proof(key.privateKey, key.x, { ...expected, signedAt: now, nonce: 'nonce-1234' })
    expect(
      verifyHostProof(value, { userId: 'user-2', machineId: expected.machineId }, now)
    ).toEqual({
      ok: false,
      reason: 'host_proof_invalid'
    })
    expect(
      verifyHostProof(value, { userId: expected.userId, machineId: 'machine-2' }, now)
    ).toEqual({
      ok: false,
      reason: 'host_proof_invalid'
    })
  })

  it('answers stale with serverTime outside the 120 s window', () => {
    const key = hostKey()
    const value = proof(key.privateKey, key.x, {
      ...expected,
      signedAt: now - 121_000,
      nonce: 'nonce-1234'
    })
    expect(verifyHostProof(value, expected, now)).toEqual({
      ok: false,
      reason: 'host_proof_stale',
      serverTime: now
    })
  })

  it('binds reset into the signed transcript', () => {
    const key = hostKey()
    const value = proof(key.privateKey, key.x, {
      ...expected,
      signedAt: now,
      nonce: 'nonce-1234',
      mode: 'mint'
    })
    expect(verifyHostProof({ ...value, reset: true }, expected, now)).toEqual({
      ok: false,
      reason: 'host_proof_invalid'
    })
  })
})
