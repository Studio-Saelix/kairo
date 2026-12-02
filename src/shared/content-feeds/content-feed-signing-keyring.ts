// Committed trust anchors for signed content feeds. This keyring is deliberately separate from
// update artifacts: the Linux update seed signs installable releases and must never sign content.
// It is empty until the owner creates a dedicated content-feed key in a protected environment.
import signingKeys from './content-feed-signing-keys.json'

export type KairoContentFeedSigningKey = {
  kid: string
  publicKeyBase64: string
  status?: 'current' | 'previous'
}

type ContentFeedKeyFile = {
  keys: Array<{ kid: string; publicKey: string; status?: string }>
}

const file: ContentFeedKeyFile = signingKeys

export const KAIRO_CONTENT_FEED_SIGNING_KEYS: readonly KairoContentFeedSigningKey[] = file.keys.map(
  (key) => ({
    kid: key.kid,
    publicKeyBase64: key.publicKey,
    status: key.status === 'current' ? 'current' : 'previous'
  })
)
