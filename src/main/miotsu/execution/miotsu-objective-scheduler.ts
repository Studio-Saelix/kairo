import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { getMiotsuCredentialStore } from '../credentials/miotsu-service'
import { MiotsuObjectiveService } from './miotsu-objective-service'

const DEFAULT_RENEWAL_MS = 5 * 60 * 1000

type Timer = ReturnType<typeof setInterval>

/**
 * Keeps a started claim's lease alive and reconciles it on a schedule. It is not a listener:
 * every tick re-reads the objective and stops when the revision, cancel or claim moved.
 */
export class MiotsuObjectiveStatusScheduler {
  private timer: Timer | null = null
  private running = false

  constructor(
    private readonly db: OrchestrationDb,
    private readonly intervalMs = DEFAULT_RENEWAL_MS
  ) {}

  start(): void {
    if (this.timer !== null) {
      return
    }
    this.timer = setInterval(() => {
      void this.tick().catch(() => {
        // A failed tick is retried on the next interval; one association never stops the timer.
      })
    }, this.intervalMs)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  async tick(): Promise<void> {
    if (this.running) {
      return
    }
    this.running = true
    try {
      // Construct the credential-backed service only on the first tick, never at startup.
      await getMiotsuObjectiveService(this.db).renewActiveStatuses()
    } finally {
      this.running = false
    }
  }
}

let service: MiotsuObjectiveService | null = null
let serviceDb: OrchestrationDb | null = null
let scheduler: MiotsuObjectiveStatusScheduler | null = null
let schedulerDb: OrchestrationDb | null = null

export function getMiotsuObjectiveService(db: OrchestrationDb): MiotsuObjectiveService {
  if (service === null || serviceDb !== db) {
    // Constructing the service must not stop the tick that asked for it.
    service = new MiotsuObjectiveService({
      store: getMiotsuCredentialStore(),
      db
    })
    serviceDb = db
  }
  return service
}

export function startMiotsuObjectiveStatusScheduler(
  db: OrchestrationDb,
  intervalMs?: number
): void {
  // Keep the only automatic advance path attached to the live database, including after a swap.
  if (scheduler !== null && schedulerDb !== db) {
    scheduler.stop()
    scheduler = null
    schedulerDb = null
  }
  scheduler ??= new MiotsuObjectiveStatusScheduler(db, intervalMs)
  schedulerDb = db
  scheduler.start()
}

export function stopMiotsuObjectiveStatusScheduler(): void {
  scheduler?.stop()
  scheduler = null
  schedulerDb = null
}

export function _resetMiotsuObjectiveServiceForTests(): void {
  scheduler?.stop()
  scheduler = null
  schedulerDb = null
  service = null
  serviceDb = null
}
