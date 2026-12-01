import { describe, expect, it } from 'vitest'
import {
  findCurrentKairoUpdateSigningKey,
  findKairoUpdateSigningKey,
  KAIRO_UPDATE_SIGNING_KEYS
} from './update-signature-keyring'

describe('update signing keyring', () => {
  it('carries the committed Kairo update trust anchor with explicit rotation', () => {
    expect(KAIRO_UPDATE_SIGNING_KEYS).toContainEqual({
      kid: 'kairo-1',
      publicKeyBase64: 'pPAE4+BbApapD2sc9PZ5S0z+UB8IK5O21aaG2VWWv7k=',
      status: 'current'
    })
    expect(KAIRO_UPDATE_SIGNING_KEYS).toContainEqual({
      kid: 'kairo-2026-01',
      publicKeyBase64: 'pPAE4+BbApapD2sc9PZ5S0z+UB8IK5O21aaG2VWWv7k=',
      status: 'previous'
    })
    expect(findCurrentKairoUpdateSigningKey()?.kid).toBe('kairo-1')
    const key = findKairoUpdateSigningKey('kairo-1')
    expect(Buffer.from(key?.publicKeyBase64 ?? '', 'base64')).toHaveLength(32)
    expect(findKairoUpdateSigningKey('rotated-away')).toBeUndefined()
  })

  it('accepts exactly one current key and at most one previous key', () => {
    expect(KAIRO_UPDATE_SIGNING_KEYS.filter((key) => key.status === 'current')).toHaveLength(1)
    expect(
      KAIRO_UPDATE_SIGNING_KEYS.filter((key) => key.status === 'previous').length
    ).toBeLessThanOrEqual(1)
  })
})
