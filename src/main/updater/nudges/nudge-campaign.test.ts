import { describe, expect, it } from 'vitest'
import { parseNudgeFeed } from './nudge-campaign'

const FEED = {
  issuedAt: '2026-12-01T00:00:00Z',
  expiresAt: '2026-12-31T00:00:00Z',
  rollout: { version: 1, flags: {} }
}

describe('nudge feed parsing', () => {
  it('accepts a signed campaign shape with a rollout block', () => {
    const parsed = parseNudgeFeed({
      id: 'campaign-2026-12',
      minVersion: '0.1.0',
      maxVersion: '0.2.0',
      issuedAt: '2026-12-01T00:00:00Z',
      expiresAt: '2026-12-31T00:00:00Z',
      rollout: { version: 1, flags: { 'mac-menu-bar-helper': { state: 'off' } } }
    })
    expect(parsed?.nudge).toEqual({
      id: 'campaign-2026-12',
      minVersion: '0.1.0',
      maxVersion: '0.2.0'
    })
    expect(parsed?.issuedAt).toBe('2026-12-01T00:00:00Z')
    expect(parsed?.expiresAt).toBe('2026-12-31T00:00:00Z')
    expect(parsed?.payload).toMatchObject({ rollout: { version: 1 } })
  })

  it('accepts a rollout-only feed and an expired campaign changes nothing', () => {
    expect(parseNudgeFeed(FEED)?.nudge).toBeNull()
    expect(
      parseNudgeFeed(
        {
          ...FEED,
          id: 'old',
          minVersion: '0.1.0',
          expiresAt: '2020-01-01T00:00:00Z'
        },
        Date.parse('2026-12-02T00:00:00Z')
      )
    ).toBeNull()
  })

  it('requires issuedAt and expiresAt, and rejects an inverted window', () => {
    const { issuedAt: _issuedAt, ...withoutIssued } = FEED
    const { expiresAt: _expiresAt, ...withoutExpires } = FEED
    expect(parseNudgeFeed(withoutIssued)).toBeNull()
    expect(parseNudgeFeed(withoutExpires)).toBeNull()
    expect(
      parseNudgeFeed({
        ...FEED,
        issuedAt: '2027-01-01T00:00:00Z',
        expiresAt: '2026-12-31T00:00:00Z'
      })
    ).toBeNull()
  })

  it('rejects unknown fields, mismatched id and range, and inverted version ranges', () => {
    expect(parseNudgeFeed({ ...FEED, id: 'campaign', minVersion: '0.1.0', extra: true })).toBeNull()
    expect(parseNudgeFeed({ ...FEED, id: 'campaign' })).toBeNull()
    expect(parseNudgeFeed({ ...FEED, minVersion: '0.1.0' })).toBeNull()
    expect(
      parseNudgeFeed({
        ...FEED,
        id: 'campaign',
        minVersion: '0.3.0',
        maxVersion: '0.2.0'
      })
    ).toBeNull()
    expect(parseNudgeFeed(null)).toBeNull()
  })
})
