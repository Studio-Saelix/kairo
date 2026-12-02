import signingKeys from './update-signing-keys.json'

/**
 * Committed trust anchors for update artifacts. The matching private seeds live only in the
 * KAIRO_UPDATE_SIGNING_KEY GitHub Actions secret. Exactly one key is `current` (what releases
 * sign with); a `previous` key stays accepted for one release so an in-flight update still
 * verifies after rotation, then it is removed.
 */
export type KairoUpdateSigningKeyStatus = 'current' | 'previous'

export type KairoUpdateSigningKey = {
  kid: string
  publicKeyBase64: string
  status?: KairoUpdateSigningKeyStatus
}

export const KAIRO_UPDATE_SIGNING_KEYS: readonly KairoUpdateSigningKey[] = signingKeys.keys.map(
  (key) => ({
    kid: key.kid,
    publicKeyBase64: key.publicKey,
    // The committed JSON is the trust config; any status other than `current` is retired.
    status: key.status === 'current' ? 'current' : 'previous'
  })
)

export function findKairoUpdateSigningKey(kid: string): KairoUpdateSigningKey | undefined {
  return KAIRO_UPDATE_SIGNING_KEYS.find((key) => key.kid === kid)
}

export function findCurrentKairoUpdateSigningKey(): KairoUpdateSigningKey | undefined {
  return KAIRO_UPDATE_SIGNING_KEYS.find((key) => key.status === 'current')
}
