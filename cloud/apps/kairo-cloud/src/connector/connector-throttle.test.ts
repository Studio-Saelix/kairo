import { describe, expect, it } from 'vitest'
import { TokenBucket } from './connector-throttle.js'

// A flood from many addresses must not grow the map without bound: idle keys expire and a hard
// ceiling evicts the oldest. Both are silent regressions if they break (memory, not behaviour).
describe('TokenBucket bounds', () => {
  it('evicts idle keys on the TTL sweep', () => {
    let now = 0
    const bucket = new TokenBucket({
      capacity: 2,
      refillPerMs: 1 / 1_000,
      idleTtlMs: 1_000,
      maxEntries: 1_000,
      now: () => now
    })
    for (let i = 0; i < 50; i += 1) {
      bucket.take(`ip-${i}`)
    }
    expect(bucket.size).toBe(50)

    now = 5_000
    // The sweep runs once every 512 takes.
    for (let i = 0; i < 512; i += 1) {
      bucket.take('hot')
    }
    expect(bucket.size).toBe(1)
  })

  it('never exceeds maxEntries, dropping the oldest first', () => {
    let now = 0
    const bucket = new TokenBucket({
      capacity: 2,
      refillPerMs: 1 / 1_000,
      idleTtlMs: 60_000,
      maxEntries: 10,
      now: () => now
    })
    for (let i = 0; i < 100; i += 1) {
      now += 1
      bucket.take(`ip-${i}`)
    }
    expect(bucket.size).toBeLessThanOrEqual(10)
    // The newest key survives the eviction of the oldest.
    expect(bucket.take('ip-99')).toBe(0)
  })
})
