export type TokenBucketOptions = {
  // Requests that may arrive back to back.
  capacity: number
  // Tokens added per millisecond; one per second is 1 / 1000.
  refillPerMs: number
  now?: () => number
}

type Bucket = { tokens: number; updatedAt: number }

// One bucket per machine token. A held poll rechecks with the database, but hello and poll entry
// points still need their own allowance so a flood cannot fill the pool or hold every poll slot.
export class TokenBucket {
  private readonly buckets = new Map<string, Bucket>()
  private readonly capacity: number
  private readonly refillPerMs: number
  private readonly now: () => number

  constructor(options: TokenBucketOptions) {
    this.capacity = options.capacity
    this.refillPerMs = options.refillPerMs
    this.now = options.now ?? Date.now
  }

  // 0 when the caller may proceed; otherwise milliseconds until one token is available.
  take(key: string): number {
    const now = this.now()
    const bucket = this.buckets.get(key) ?? { tokens: this.capacity, updatedAt: now }
    const refilled = Math.max(0, now - bucket.updatedAt) * this.refillPerMs
    bucket.tokens = Math.min(this.capacity, bucket.tokens + refilled)
    bucket.updatedAt = now
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1
      this.buckets.set(key, bucket)
      return 0
    }
    this.buckets.set(key, bucket)
    return Math.ceil((1 - bucket.tokens) / this.refillPerMs)
  }
}
