/** Everything an artifact write or read is bounded by; the client enforces the same sizes. */
type ArtifactLimitValues = {
  maxContentBytes: number
  maxRequestBytes: number
  maxArtifactsPerAccount: number
  maxBytesPerAccount: number
  writeLimitPerHour: number
  readLimitPerHour: number
  windowMs: number
  lifetimeMs: number
  sweepGraceMs: number
}

export const ARTIFACT_LIMITS: ArtifactLimitValues = {
  maxContentBytes: 10 * 1024 * 1024,
  // JSON escaping keeps a 10 MiB document under this; the client caps the serialized request too.
  maxRequestBytes: 11 * 1024 * 1024,
  maxArtifactsPerAccount: 200,
  maxBytesPerAccount: 256 * 1024 * 1024,
  writeLimitPerHour: 60,
  readLimitPerHour: 600,
  windowMs: 60 * 60_000,
  lifetimeMs: 30 * 24 * 60 * 60_000,
  // Sweep grace: a crashed write's orphan or a just-deleted blob is never removed mid-flight.
  sweepGraceMs: 7 * 24 * 60 * 60_000
}

export type ArtifactLimitOverrides = Partial<ArtifactLimitValues>

export type RateLimitScope = 'account' | 'network'

export type RateLimitDecision =
  | { allowed: true }
  | {
      allowed: false
      limit: number
      windowSeconds: number
      retryAfterSeconds: number
      resetAt: string
    }

type Window = { count: number; resetAt: number }

// Fixed one-hour windows keyed by account (or client address for the public link). In-memory is
// enough for the single-instance deployment; a restart only forgives an unfinished window.
export class HourlyRateLimiter {
  private readonly windows = new Map<string, Window>()
  private readonly windowMs: number
  private readonly now: () => number
  private readonly maxKeys: number

  constructor(options: { windowMs?: number; now?: () => number; maxKeys?: number } = {}) {
    this.windowMs = options.windowMs ?? ARTIFACT_LIMITS.windowMs
    this.now = options.now ?? (() => Date.now())
    this.maxKeys = options.maxKeys ?? 10_000
  }

  take(key: string, limit: number): RateLimitDecision {
    const now = this.now()
    let window = this.windows.get(key)
    if (window === undefined || window.resetAt <= now) {
      if (this.windows.size >= this.maxKeys) {
        this.prune(now)
      }
      window = { count: 0, resetAt: now + this.windowMs }
      this.windows.set(key, window)
    }
    if (window.count >= limit) {
      return {
        allowed: false,
        limit,
        windowSeconds: Math.round(this.windowMs / 1_000),
        retryAfterSeconds: Math.max(1, Math.ceil((window.resetAt - now) / 1_000)),
        resetAt: new Date(window.resetAt).toISOString()
      }
    }
    window.count += 1
    return { allowed: true }
  }

  private prune(now: number): void {
    for (const [key, window] of this.windows) {
      if (window.resetAt <= now) {
        this.windows.delete(key)
      }
    }
  }
}
