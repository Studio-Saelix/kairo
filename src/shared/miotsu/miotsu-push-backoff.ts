import {
  MIOTSU_PUSH_DEFAULT_HEARTBEAT_MS,
  MIOTSU_PUSH_MAX_HEARTBEAT_MS,
  MIOTSU_PUSH_MIN_HEARTBEAT_MS
} from './miotsu-push-types'

export const MIOTSU_PUSH_BACKOFF_BASE_MS = 1_000
export const MIOTSU_PUSH_BACKOFF_CAP_MS = 60_000
const JITTER_LOW = 0.5
const JITTER_HIGH = 1.5

/**
 * Bounded exponential backoff with full jitter around the exponential step. A reconnect storm after
 * a server deploy must not turn into a tight loop. `random` is injectable for tests.
 */
export function nextMiotsuPushBackoffMs(
  attempt: number,
  random: () => number = Math.random
): number {
  const step = Math.max(0, Math.floor(attempt))
  const exponential = Math.min(
    MIOTSU_PUSH_BACKOFF_CAP_MS,
    MIOTSU_PUSH_BACKOFF_BASE_MS * 2 ** Math.min(step, 16)
  )
  const jitter = JITTER_LOW + random() * (JITTER_HIGH - JITTER_LOW)
  return Math.max(250, Math.min(MIOTSU_PUSH_BACKOFF_CAP_MS, Math.round(exponential * jitter)))
}

/** Two missed heartbeats mean the stream is idle; add a small scheduling allowance. */
export function miotsuPushHeartbeatTimeoutMs(heartbeatMs: number): number {
  const bounded = Math.min(
    MIOTSU_PUSH_MAX_HEARTBEAT_MS,
    Math.max(MIOTSU_PUSH_MIN_HEARTBEAT_MS, heartbeatMs)
  )
  return bounded * 2 + 1_000
}

export function clampMiotsuPushHeartbeatMs(value: number | null | undefined): number {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return MIOTSU_PUSH_DEFAULT_HEARTBEAT_MS
  }
  return Math.min(MIOTSU_PUSH_MAX_HEARTBEAT_MS, Math.max(MIOTSU_PUSH_MIN_HEARTBEAT_MS, value))
}
