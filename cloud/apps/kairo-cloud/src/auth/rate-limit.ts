export type BackoffOptions = {
  threshold?: number
  baseDelayMs?: number
  maxDelayMs?: number
  now?: () => number
}

type Entry = { failures: number; blockedUntil: number }

// Per-key exponential backoff. A success forgets the key entirely, as the next user request may
// legitimately be the same household behind one IP.
export class FailureBackoff {
  private readonly entries = new Map<string, Entry>()
  private readonly threshold: number
  private readonly baseDelayMs: number
  private readonly maxDelayMs: number
  private readonly now: () => number

  constructor(options: BackoffOptions = {}) {
    this.threshold = options.threshold ?? 5
    this.baseDelayMs = options.baseDelayMs ?? 30_000
    this.maxDelayMs = options.maxDelayMs ?? 15 * 60_000
    this.now = options.now ?? Date.now
  }

  // Milliseconds the caller must wait, or 0 when the key may try now.
  retryAfterMs(key: string): number {
    const entry = this.entries.get(key)
    if (!entry) return 0
    const remaining = entry.blockedUntil - this.now()
    return remaining > 0 ? remaining : 0
  }

  recordFailure(key: string): void {
    const entry = this.entries.get(key) ?? { failures: 0, blockedUntil: 0 }
    entry.failures += 1
    if (entry.failures >= this.threshold) {
      const exponent = entry.failures - this.threshold
      entry.blockedUntil = this.now() + Math.min(this.maxDelayMs, this.baseDelayMs * 2 ** exponent)
    }
    this.entries.set(key, entry)
  }

  recordSuccess(key: string): void {
    this.entries.delete(key)
  }

  clear(): void {
    this.entries.clear()
  }
}

// Bounds concurrent 32 MiB scrypt hashes; the queue is unbounded but requests are cheap to hold.
export class Semaphore {
  private active = 0
  private readonly waiters: Array<() => void> = []

  constructor(private readonly limit: number) {}

  async run<T>(work: () => Promise<T>): Promise<T> {
    await this.acquire()
    try {
      return await work()
    } finally {
      this.release()
    }
  }

  private acquire(): Promise<void> {
    if (this.active < this.limit) {
      this.active += 1
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      this.waiters.push(() => {
        this.active += 1
        resolve()
      })
    })
  }

  private release(): void {
    this.active -= 1
    const next = this.waiters.shift()
    if (next) next()
  }
}
