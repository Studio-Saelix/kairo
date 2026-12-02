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
  private readonly service: MiotsuObjectiveService
  private timer: Timer | null = null
  private running = false

  constructor(
    service: MiotsuObjectiveService,
    private readonly intervalMs = DEFAULT_RENEWAL_MS
  ) {
    this.service = service
  }

  start(): void {
    if (this.timer !== null) {
      return
    }
    this.timer = setInterval(() => {
      void this.tick()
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
      await this.service.renewActiveStatuses()
    } finally {
      this.running = false
    }
  }
}

let service: MiotsuObjectiveService | null = null
let scheduler: MiotsuObjectiveStatusScheduler | null = null

export function getMiotsuObjectiveService(db: OrchestrationDb): MiotsuObjectiveService {
  service ??= new MiotsuObjectiveService({
    store: getMiotsuCredentialStore(),
    db
  })
  return service
}

export function startMiotsuObjectiveStatusScheduler(db: OrchestrationDb): void {
  scheduler ??= new MiotsuObjectiveStatusScheduler(getMiotsuObjectiveService(db))
  scheduler.start()
}

export function stopMiotsuObjectiveStatusScheduler(): void {
  scheduler?.stop()
  scheduler = null
}

export function _resetMiotsuObjectiveServiceForTests(): void {
  scheduler?.stop()
  scheduler = null
  service = null
}
