import {
  KAIRO_CONTENT_FEED_SIGNING_KEYS,
  type KairoContentFeedSigningKey
} from '../../shared/content-feeds/content-feed-signing-keyring'
import {
  decodeUpdatePublicKey,
  parseUpdateSignatureEnvelope,
  sha512Hex,
  verifyEd25519
} from '../updater/signed-update/update-signature'

export const KAIRO_CONTENT_FEED_SIGNATURE_PREFIX = 'kairo-content-feed-v1'

/** Only the rollout and nudge feed changes app behaviour, so only it is signed. */
export type KairoContentFeedKind = 'nudge'

export function canonicalContentFeedSignatureMessage(
  kind: KairoContentFeedKind,
  feedSha512Hex: string
): string {
  return `${KAIRO_CONTENT_FEED_SIGNATURE_PREFIX} ${kind} ${feedSha512Hex}`
}

/**
 * A feed is used only when its detached signature verifies against the committed content-feed
 * keyring. The kind in the signed message stops a signature for one feed being replayed for
 * another. Only the dedicated content-feed key is trusted; a signature from any other key fails.
 */
export function verifyKairoContentFeedSignature(input: {
  kind: KairoContentFeedKind
  text: string
  envelopeText: string
  keys?: readonly KairoContentFeedSigningKey[]
}): boolean {
  const envelope = parseUpdateSignatureEnvelope(input.envelopeText)
  if (!envelope) {
    return false
  }
  const key = (input.keys ?? KAIRO_CONTENT_FEED_SIGNING_KEYS).find(
    (candidate) => candidate.kid === envelope.kid
  )
  if (!key) {
    return false
  }
  const publicKey = decodeUpdatePublicKey(key)
  if (!publicKey) {
    return false
  }
  const message = canonicalContentFeedSignatureMessage(
    input.kind,
    sha512Hex(Buffer.from(input.text, 'utf8'))
  )
  return verifyEd25519(message, envelope.signature, publicKey)
}
