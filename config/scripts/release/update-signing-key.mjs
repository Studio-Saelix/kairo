import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'

// PKCS#8 wrapper for a raw Ed25519 seed; Node derives the SPKI public key from it.
const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex')
// SPKI wrapper for a raw 32-byte Ed25519 public key.
const SPKI_ED25519_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')
const SEED_BYTES = 32

export function deriveUpdateSigningKey(seedBase64) {
  const seed = Buffer.from(seedBase64 ?? '', 'base64')
  if (seed.length !== SEED_BYTES) {
    throw new Error(`update signing key must be base64 of a ${SEED_BYTES}-byte Ed25519 seed`)
  }
  const privateKey = createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]),
    format: 'der',
    type: 'pkcs8'
  })
  const spki = createPublicKey(privateKey).export({ format: 'der', type: 'spki' })
  return {
    privateKey,
    publicKeyBase64: spki.subarray(spki.length - SEED_BYTES).toString('base64')
  }
}

export function signUpdateMessage(privateKey, message) {
  return sign(null, Buffer.from(message, 'utf8'), privateKey)
}

/** Verifies with a committed public key, so the private seed is never needed. */
export function verifyUpdateMessage(publicKeyBase64, message, signature) {
  const raw = Buffer.from(publicKeyBase64 ?? '', 'base64')
  if (raw.length !== SEED_BYTES) {
    return false
  }
  try {
    const publicKey = createPublicKey({
      key: Buffer.concat([SPKI_ED25519_PREFIX, raw]),
      format: 'der',
      type: 'spki'
    })
    return verify(null, Buffer.from(message, 'utf8'), publicKey, signature)
  } catch {
    return false
  }
}
