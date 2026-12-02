import { describe, expect, it } from 'vitest'
import { parseNudgeFeed } from './nudge-campaign'

describe('nudge feed parsing', () => {
  it('accepts a signed campaign shape with a rollout block', () => {
    const parsed = parseNudgeFeed({
      id: 'campaign-2026-12',
      minVersion: '0.1.0',
      maxVersion: '0.2.0',
      expiresAt: '2026-12-31T00:00:00Z',
      rollout: { version: 1, flags: { 'mac-menu-bar-helper': { state: 'off' } } }
    })
    expect(parsed?.nudge).toEqual({
      id: 'campaign-2026-12',
      minVersion: '0.1.0',
      maxVersion: '0.2.0'
    })
    expect(parsed?.payload).toMatchObject({ rollout: { version: 1 } })
  })

  it('accepts a rollout-only feed and an expired campaign changes nothing', () => {
    expect(parseNudgeFeed({ rollout: { version: 1, flags: {} } })?.nudge).toBeNull()
    expect(
      parseNudgeFeed(
        {
          id: 'old',
          minVersion: '0.1.0',
          expiresAt: '2020-01-01T00:00:00Z'
        },
        Date.parse('2026-12-02T00:00:00Z')
      )
    ).toBeNull()
  })

  it('rejects unknown fields, mismatched id and range, and inverted ranges', () => {
    expect(parseNudgeFeed({ id: 'campaign', minVersion: '0.1.0', extra: true })).toBeNull()
    expect(parseNudgeFeed({ id: 'campaign' })).toBeNull()
    expect(parseNudgeFeed({ minVersion: '0.1.0' })).toBeNull()
    expect(parseNudgeFeed({ id: 'campaign', minVersion: '0.3.0', maxVersion: '0.2.0' })).toBeNull()
    expect(parseNudgeFeed(null)).toBeNull()
  })
})
