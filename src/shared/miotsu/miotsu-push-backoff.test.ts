import { describe, expect, it } from 'vitest'
import {
  clampMiotsuPushHeartbeatMs,
  miotsuPushHeartbeatTimeoutMs,
  nextMiotsuPushBackoffMs
} from './miotsu-push-backoff'

describe('Miotsu push backoff', () => {
  it('grows exponentially, applies jitter and stays capped', () => {
    expect(nextMiotsuPushBackoffMs(0, () => 0)).toBe(500)
    expect(nextMiotsuPushBackoffMs(0, () => 1)).toBe(1500)
    expect(nextMiotsuPushBackoffMs(1, () => 0)).toBe(1000)
    expect(nextMiotsuPushBackoffMs(2, () => 0)).toBe(2000)
    expect(nextMiotsuPushBackoffMs(20, () => 1)).toBe(60_000)
  })

  it('treats two missed heartbeats as idle and clamps the server value', () => {
    expect(miotsuPushHeartbeatTimeoutMs(10_000)).toBe(21_000)
    expect(miotsuPushHeartbeatTimeoutMs(1)).toBe(11_000)
    expect(miotsuPushHeartbeatTimeoutMs(60_000)).toBe(61_000)
    expect(clampMiotsuPushHeartbeatMs(1_000)).toBe(5_000)
    expect(clampMiotsuPushHeartbeatMs(60_000)).toBe(30_000)
    expect(clampMiotsuPushHeartbeatMs(null)).toBe(10_000)
  })
})
