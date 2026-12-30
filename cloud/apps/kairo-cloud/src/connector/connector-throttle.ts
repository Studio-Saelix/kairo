export type TokenBucketOptions = {
  // Requests that may arrive back to back.
  capacity: number
  // Tokens added per millisecond; one per second is 1 / 1000.
  refillPerMs: number
  // Drop a bucket once it has been idle this long. Defaults to twice the refill-to-full interval,
  // with a one-minute floor.
  idleTtlMs?: number
  // Hard ceiling on tracked keys; the oldest are dropped first. Defaults to 20 000.
  maxEntries?: number
  now?: () => number
}

type Bucket = { tokens: number; updatedAt: number }

// One bucket per machine token. A held poll rechecks with the database, but hello and poll entry
// points still need their own allowance so a flood cannot fill the pool or hold every poll slot.
// Idle keys are swept on a TTL and the map has a hard ceiling, so a distributed flood cannot grow
// it without bound. Evicting a key resets its allowance: memory safety wins over a strict limit.
export class TokenBucket {
  private readonly buckets = new Map<string, Bucket>()
  private readonly capacity: number
  private readonly refillPerMs: number
  private readonly idleTtlMs: number
  private readonly maxEntries: number
  private readonly now: () => number
  private takes = 0

  constructor(options: TokenBucketOptions) {
    this.capacity = options.capacity
    this.refillPerMs = options.refillPerMs
    this.idleTtlMs =
      options.idleTtlMs ?? Math.max(60_000, Math.ceil((options.capacity / options.refillPerMs) * 2))
    this.maxEntries = options.maxEntries ?? 20_000
    this.now = options.now ?? Date.now
  }

  // 0 when the caller may proceed; otherwise milliseconds until one token is available.
  take(key: string): number {
    const now = this.now()
    const bucket = this.buckets.get(key) ?? { tokens: this.capacity, updatedAt: now }
    const refilled = Math.max(0, now - bucket.updatedAt) * this.refillPerMs
    bucket.tokens = Math.min(this.capacity, bucket.tokens + refilled)
    bucket.updatedAt = now
    const waitMs = bucket.tokens >= 1 ? 0 : Math.ceil((1 - bucket.tokens) / this.refillPerMs)
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1
    }
    this.buckets.set(key, bucket)
    this.enforceBounds(now)
    return waitMs
  }

  get size(): number {
    return this.buckets.size
  }

  private enforceBounds(now: number): void {
    this.takes += 1
    // One full TTL pass every 512 takes keeps the per-request cost flat.
    if (this.takes % 512 === 0) {
      for (const [key, bucket] of this.buckets) {
        if (now - bucket.updatedAt > this.idleTtlMs) {
          this.buckets.delete(key)
        }
      }
    }
    if (this.buckets.size > this.maxEntries) {
      const oldest = [...this.buckets.entries()].sort((a, b) => a[1].updatedAt - b[1].updatedAt)
      const drop = this.buckets.size - Math.floor(this.maxEntries * 0.9)
      for (let i = 0; i < drop; i += 1) {
        const entry = oldest[i]
        if (entry !== undefined) {
          this.buckets.delete(entry[0])
        }
      }
    }
  }
}
