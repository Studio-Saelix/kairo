import { describe, expect, it } from 'vitest'
import { comparePublications, publicationFor } from './publish-content-feed.mjs'
import { validateContentFeed, validateSignature } from './validate-content-feed.mjs'

const NOW = Date.parse('2026-12-02T00:00:00Z')
const FEED = {
  issuedAt: '2026-12-01T00:00:00Z',
  expiresAt: '2026-12-31T00:00:00Z',
  rollout: { version: 1, flags: {} }
}
const text = (value) => JSON.stringify(value)

describe('content feed contract validator', () => {
  it('accepts a well-formed, current, non-future feed', () => {
    expect(validateContentFeed(text(FEED), NOW)).toEqual({ ok: true, errors: [] })
  })

  it('refuses an expired or future-dated feed', () => {
    expect(validateContentFeed(text({ ...FEED, expiresAt: '2026-12-01T12:00:00Z' }), NOW).ok).toBe(
      false
    )
    expect(validateContentFeed(text({ ...FEED, issuedAt: '2026-12-02T01:00:00Z' }), NOW).ok).toBe(
      false
    )
  })

  it('refuses unknown top-level keys and an invalid rollout', () => {
    expect(validateContentFeed(text({ ...FEED, extra: true }), NOW).ok).toBe(false)
    expect(
      validateContentFeed(
        text({
          ...FEED,
          rollout: { version: 1, flags: { 'mac-menu-bar-helper': { state: 'x' } } }
        }),
        NOW
      ).ok
    ).toBe(false)
  })

  it('refuses a feed above the byte cap', () => {
    expect(validateContentFeed('x'.repeat(256 * 1024 + 1), NOW).ok).toBe(false)
  })

  it('checks the signature envelope size and shape', () => {
    const good = text({
      kid: 'kairo-feed-1',
      signature: Buffer.alloc(64, 1).toString('base64')
    })
    expect(validateSignature(good)).toEqual({ ok: true, errors: [] })
    expect(validateSignature('x'.repeat(4 * 1024 + 1)).ok).toBe(false)
    expect(validateSignature(text({ kid: '', signature: 'x' })).ok).toBe(false)
  })
})

describe('content feed publication ordering', () => {
  it('hashes the feed bytes and reads its issuance', () => {
    expect(publicationFor(text(FEED), 'abc')).toMatchObject({
      issuedAt: FEED.issuedAt,
      sourceCommit: 'abc'
    })
  })

  it('publishes newer issuance, accepts the same bytes, and refuses the rest', () => {
    const current = { issuedAt: '2026-12-02T00:00:00Z', digest: 'a'.repeat(64) }
    expect(comparePublications(null, current)).toBe('publish')
    expect(comparePublications(current, { ...current, issuedAt: '2026-12-03T00:00:00Z' })).toBe(
      'publish'
    )
    expect(comparePublications(current, current)).toBe('same')
    expect(comparePublications(current, { ...current, digest: 'b'.repeat(64) })).toBe('conflict')
    expect(comparePublications(current, { ...current, issuedAt: '2026-12-01T00:00:00Z' })).toBe(
      'stale'
    )
    expect(comparePublications(current, { ...current, issuedAt: 'not-a-date' })).toBe('invalid')
  })
})
