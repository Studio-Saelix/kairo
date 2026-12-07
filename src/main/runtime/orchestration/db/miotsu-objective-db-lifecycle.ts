import type { OrchestrationDb } from './orchestration-db'
import {
  startMiotsuObjectiveStatusScheduler,
  stopMiotsuObjectiveStatusScheduler
} from '../../../miotsu/execution/miotsu-objective-scheduler'

export function startMiotsuObjectiveSchedulerForRuntime(
  db: OrchestrationDb,
  runtime: unknown
): void {
  startMiotsuObjectiveStatusScheduler(db, undefined, runtime as never)
}

export function stopMiotsuObjectiveScheduler(): void {
  stopMiotsuObjectiveStatusScheduler()
}
