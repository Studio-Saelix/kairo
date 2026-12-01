import { describe, expect, it } from 'vitest'
import { clientIpFrom } from './client-ip.js'

describe('clientIpFrom', () => {
  it('ignores X-Forwarded-For when no proxy hop is trusted', () => {
    expect(clientIpFrom('203.0.113.9, 198.51.100.4', '10.0.0.1', 0)).toBe('10.0.0.1')
    expect(clientIpFrom('203.0.113.9', undefined, 0)).toBeNull()
  })

  it('reads the entry added by the configured trusted hops', () => {
    expect(clientIpFrom('203.0.113.9', '10.0.0.1', 1)).toBe('203.0.113.9')
    expect(clientIpFrom('203.0.113.9, 198.51.100.4', '10.0.0.1', 1)).toBe('198.51.100.4')
    expect(clientIpFrom('203.0.113.9, 198.51.100.4', '10.0.0.1', 2)).toBe('203.0.113.9')
  })

  it('falls back to the socket address and rejects a malformed forwarded value', () => {
    expect(clientIpFrom('not-an-ip', '10.0.0.1', 1)).toBe('10.0.0.1')
    expect(clientIpFrom(undefined, '10.0.0.1', 1)).toBe('10.0.0.1')
  })
})
