import signingKeys from './update-signing-keys.json'

/**
 * Committed trust anchors for update artifacts. The matching private seeds live only in the
 * KAIRO_UPDATE_SIGNING_KEY GitHub Actions secret; rotate by adding a new kid here first.
 */
export type KairoUpdateSigningKey = {
  kid: string
  publicKeyBase64: string
}

export const KAIRO_UPDATE_SIGNING_KEYS: readonly KairoUpdateSigningKey[] = signingKeys.keys.map(
  (key) => ({ kid: key.kid, publicKeyBase64: key.publicKey })
)

export function findKairoUpdateSigningKey(kid: string): KairoUpdateSigningKey | undefined {
  return KAIRO_UPDATE_SIGNING_KEYS.find((key) => key.kid === kid)
}
