import nacl from 'tweetnacl'
import { describe, expect, it } from 'vitest'
import {
  canonicalUpdateSignatureMessage,
  encodeUpdateSignatureEnvelope,
  sha512Hex,
  verifyEd25519
} from '../updater/signed-update/update-signature'
import { KAIRO_CONTENT_FEED_SIGNING_KEYS } from '../../shared/content-feeds/content-feed-signing-keyring'
import {
  canonicalContentFeedSignatureMessage,
  verifyKairoContentFeedSignature
} from './content-feed-signature'

const pair = nacl.sign.keyPair()
const keys = [
  {
    kid: 'kairo-test',
    publicKeyBase64: Buffer.from(pair.publicKey).toString('base64'),
    status: 'current' as const
  }
]

function signedFeed(text: string, kid = 'kairo-test', secret = pair.secretKey): string {
  const message = canonicalContentFeedSignatureMessage(
    'nudge',
    sha512Hex(Buffer.from(text, 'utf8'))
  )
  return encodeUpdateSignatureEnvelope(
    kid,
    nacl.sign.detached(new TextEncoder().encode(message), secret)
  )
}

describe('Kairo content feed signature', () => {
  const text = JSON.stringify({ rollout: { version: 1, flags: {} } })

  it('accepts a feed signed by a committed key', () => {
    expect(
      verifyKairoContentFeedSignature({
        kind: 'nudge',
        text,
        envelopeText: signedFeed(text),
        keys
      })
    ).toBe(true)
  })

  it('refuses tampered bytes, unknown keys, and malformed envelopes', () => {
    expect(
      verifyKairoContentFeedSignature({
        kind: 'nudge',
        text: `${text} `,
        envelopeText: signedFeed(text),
        keys
      })
    ).toBe(false)
    expect(
      verifyKairoContentFeedSignature({
        kind: 'nudge',
        text,
        envelopeText: signedFeed(text, 'unknown'),
        keys
      })
    ).toBe(false)
    expect(
      verifyKairoContentFeedSignature({
        kind: 'nudge',
        text,
        envelopeText: 'not-json',
        keys
      })
    ).toBe(false)
  })

  it('does not accept a signature from a key outside the committed content-feed keyring', () => {
    expect(KAIRO_CONTENT_FEED_SIGNING_KEYS.map((key) => key.kid)).toEqual(['kairo-feed-1'])
    expect(
      verifyKairoContentFeedSignature({ kind: 'nudge', text, envelopeText: signedFeed(text) })
    ).toBe(false)
  })

  it('binds the signed message to the feed kind', () => {
    expect(canonicalContentFeedSignatureMessage('nudge', 'a'.repeat(128))).toBe(
      `kairo-content-feed-v1 nudge ${'a'.repeat(128)}`
    )
  })

  it('keeps feed and update signatures in separate domains', () => {
    const feedMessage = canonicalContentFeedSignatureMessage(
      'nudge',
      sha512Hex(Buffer.from(text, 'utf8'))
    )
    const updateMessage = canonicalUpdateSignatureMessage({
      kid: 'kairo-test',
      version: '1.4.215',
      platform: 'linux-x64',
      sha512Hex: sha512Hex(Buffer.from(text, 'utf8')),
      filename: 'nudge.json'
    })

    const feedSignature = nacl.sign.detached(new TextEncoder().encode(feedMessage), pair.secretKey)
    const updateSignature = nacl.sign.detached(
      new TextEncoder().encode(updateMessage),
      pair.secretKey
    )

    expect(verifyEd25519(updateMessage, feedSignature, pair.publicKey)).toBe(false)
    expect(
      verifyKairoContentFeedSignature({
        kind: 'nudge',
        text,
        envelopeText: encodeUpdateSignatureEnvelope('kairo-test', updateSignature),
        keys
      })
    ).toBe(false)
  })
})
