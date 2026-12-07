import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { beforeDeadline, monotonicNow } from '../../../shared/concurrency/deadline-settle-notifier'
import { getMiotsuCredentialStore } from '../credentials/miotsu-service'
import { MiotsuObjectiveService } from './miotsu-objective-service'
import type { MiotsuObjectiveExecutionPorts } from './miotsu-objective-execution-ports'

const DEFAULT_RENEWAL_MS = 5 * 60 * 1000
// A hung resume must not hold the only loop that renews every claim; abandon it at twice the interval.
const MIN_TICK_DEADLINE_MS = 60 * 1000

type Timer = ReturnType<typeof setInterval>

/** Loads the real adapters on first use so the scheduler never holds a worker-start import cycle. */
export function lazyProductionPorts(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb
): MiotsuObjectiveExecutionPorts {
  let loaded: Promise<MiotsuObjectiveExecutionPorts> | null = null
  const ports = (): Promise<MiotsuObjectiveExecutionPorts> =>
    (loaded ??= import('./miotsu-objective-production-adapters').then((module) =>
      module.createMiotsuObjectiveExecutionPorts(runtime, db)
    ))
  return {
    dispatch: async (task) => (await ports()).dispatch!(task),
    probe: async (input) => (await ports()).probe!(input),
    merge: async (request) => (await ports()).merge!(request),
    // Without this the production executor never syncs the branch and a dependent starts
    // from the base its prerequisite merged past (scenario B's merge conflict).
    syncBranch: async (request) => (await ports()).syncBranch!(request),
    findOpenPullRequest: async (request) => (await ports()).findOpenPullRequest!(request),
    retireAttempt: async (request) => (await ports()).retireAttempt!(request)
  }
}

/**
 * Keeps a started claim's lease alive and reconciles it on a schedule. It is not a listener:
 * every tick re-reads the objective and stops when the revision, cancel or claim moved. The
 * interval is monotonic, so a forward wall-clock jump neither skips nor delays a tick.
 */
export class MiotsuObjectiveStatusScheduler {
  private timer: Timer | null = null
  private running = false

  constructor(
    private readonly db: OrchestrationDb,
    private readonly intervalMs = DEFAULT_RENEWAL_MS,
    private readonly runtime?: OrcaRuntimeService,
    /** Monotonic clock for the tick deadline; wall-clock changes never move it. */
    private readonly now: () => number = monotonicNow
  ) {}

  start(): void {
    if (this.timer !== null) {
      return
    }
    this.timer = setInterval(() => {
      void this.runScheduledTick()
    }, this.intervalMs)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  private async runScheduledTick(): Promise<void> {
    try {
      await this.tick()
    } catch {
      // A failed tick is retried on the next interval; one association never stops the timer.
    }
  }

  async tick(): Promise<void> {
    if (this.running) {
      return
    }
    this.running = true
    const deadline = this.now() + Math.max(this.intervalMs * 2, MIN_TICK_DEADLINE_MS)
    try {
      // Construct the credential-backed service only on the first tick, never at startup.
      await beforeDeadline(
        getMiotsuObjectiveService(this.db, this.runtime).renewActiveStatuses(),
        deadline
      )
      // A deadline abandons a hung resume; the next interval resumes the same claim.
    } finally {
      this.running = false
    }
  }
}

let service: MiotsuObjectiveService | null = null
let serviceDb: OrchestrationDb | null = null
let serviceRuntime: OrcaRuntimeService | undefined
let scheduler: MiotsuObjectiveStatusScheduler | null = null
let schedulerDb: OrchestrationDb | null = null
let schedulerRuntime: OrcaRuntimeService | undefined

export function getMiotsuObjectiveService(
  db: OrchestrationDb,
  runtime?: OrcaRuntimeService
): MiotsuObjectiveService {
  if (service === null || serviceDb !== db || serviceRuntime !== runtime) {
    // Constructing the service must not stop the tick that asked for it.
    service = new MiotsuObjectiveService({
      store: getMiotsuCredentialStore(),
      db,
      ...(runtime === undefined ? {} : { execution: lazyProductionPorts(runtime, db) }),
      ...(runtime === undefined
        ? {}
        : {
            stopWorker: async (dispatchId: string) => {
              const { stopWorkerAndHelpers } =
                await import('../../runtime/rpc/methods/orchestration/worker/worker-stop')
              return stopWorkerAndHelpers(runtime, dispatchId, {
                callerFingerprint: 'miotsu-scheduler',
                requestId: `miotsu-stop:${dispatchId}`,
                method: 'orchestration.workerStop',
                payloadHash: ''
              })
            }
          })
    })
    serviceDb = db
    serviceRuntime = runtime
  }
  return service
}

export function startMiotsuObjectiveStatusScheduler(
  db: OrchestrationDb,
  intervalMs?: number,
  runtime?: OrcaRuntimeService
): void {
  // Keep the only automatic advance path attached to the live database, including after a swap.
  if (scheduler !== null && (schedulerDb !== db || schedulerRuntime !== runtime)) {
    scheduler.stop()
    scheduler = null
    schedulerDb = null
  }
  scheduler ??= new MiotsuObjectiveStatusScheduler(db, intervalMs, runtime)
  schedulerDb = db
  schedulerRuntime = runtime
  scheduler.start()
}

export function stopMiotsuObjectiveStatusScheduler(): void {
  scheduler?.stop()
  scheduler = null
  schedulerDb = null
  schedulerRuntime = undefined
}

export function _resetMiotsuObjectiveServiceForTests(): void {
  scheduler?.stop()
  scheduler = null
  schedulerDb = null
  schedulerRuntime = undefined
  service = null
  serviceDb = null
  serviceRuntime = undefined
}
