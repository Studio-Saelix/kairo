import { describe, expect, it } from 'vitest'
import { findKairoUpdateSigningKey, KAIRO_UPDATE_SIGNING_KEYS } from './update-signature-keyring'

describe('update signing keyring', () => {
  it('carries the committed Kairo update trust anchor', () => {
    expect(KAIRO_UPDATE_SIGNING_KEYS).toContainEqual({
      kid: 'kairo-1',
      publicKeyBase64: 'pPAE4+BbApapD2sc9PZ5S0z+UB8IK5O21aaG2VWWv7k='
    })
    const key = findKairoUpdateSigningKey('kairo-1')
    expect(Buffer.from(key?.publicKeyBase64 ?? '', 'base64')).toHaveLength(32)
    expect(findKairoUpdateSigningKey('kairo-2026-01')).toBeUndefined()
  })
})
