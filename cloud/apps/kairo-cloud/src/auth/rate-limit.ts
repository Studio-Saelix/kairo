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
    if (!entry) {
      return 0
    }
    const remaining = entry.blockedUntil - this.now()
    return Math.max(remaining, 0)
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

export class SemaphoreBusyError extends Error {
  override name = 'SemaphoreBusyError'
}

type Waiter = { grant: () => void; reject: (error: Error) => void; timer: NodeJS.Timeout }

// Bounds concurrent 32 MiB scrypt hashes. The waiter queue is capped and timed so a burst cannot
// pin an unbounded number of sockets behind hashing.
export class Semaphore {
  private active = 0
  private readonly waiters: Waiter[] = []
  private readonly maxQueue: number
  private readonly timeoutMs: number

  constructor(
    private readonly limit: number,
    options: { maxQueue?: number; timeoutMs?: number } = {}
  ) {
    this.maxQueue = options.maxQueue ?? 64
    this.timeoutMs = options.timeoutMs ?? 5_000
  }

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
    if (this.waiters.length >= this.maxQueue) {
      return Promise.reject(new SemaphoreBusyError('scrypt queue is full'))
    }
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        grant: () => {
          clearTimeout(waiter.timer)
          this.active += 1
          resolve()
        },
        reject,
        timer: setTimeout(() => {
          const index = this.waiters.indexOf(waiter)
          if (index !== -1) {
            this.waiters.splice(index, 1)
          }
          reject(new SemaphoreBusyError('scrypt queue timed out'))
        }, this.timeoutMs)
      }
      waiter.timer.unref()
      this.waiters.push(waiter)
    })
  }

  private release(): void {
    this.active -= 1
    const next = this.waiters.shift()
    if (next) {
      next.grant()
    }
  }
}
