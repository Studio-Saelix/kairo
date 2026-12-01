import { describe, expect, it } from 'vitest'
import { isMiotsuTokenPrefix, miotsuTokenDisplayPrefix } from './miotsu-token-prefix'

describe('miotsu token display prefix', () => {
  it('keeps only a short display label and never the whole token', () => {
    const token = 'sct_0123456789abcdef'
    const prefix = miotsuTokenDisplayPrefix(token)
    expect(prefix).toBe('sct_0123…')
    expect(prefix).not.toBe(token)
    expect(token.startsWith(prefix?.slice(0, -1) ?? '')).toBe(true)
  })

  it('refuses to expose a token short enough to be revealed by its prefix', () => {
    expect(miotsuTokenDisplayPrefix('sct_0123')).toBeNull()
    expect(miotsuTokenDisplayPrefix('')).toBeNull()
  })

  it('accepts only a bounded ellipsized prefix from a stored record', () => {
    expect(isMiotsuTokenPrefix('sct_0123…')).toBe(true)
    expect(isMiotsuTokenPrefix('sct_0123456789abcdef')).toBe(false)
    expect(isMiotsuTokenPrefix('ab…')).toBe(false)
    expect(isMiotsuTokenPrefix('sct 0123…')).toBe(false)
    expect(isMiotsuTokenPrefix(null)).toBe(false)
  })
})
