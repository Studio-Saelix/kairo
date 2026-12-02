import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type {
  MiotsuObjectiveExecutionAdvance,
  MiotsuObjectiveExecutionBindingResult,
  MiotsuObjectiveExecutionSnapshot,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation
} from '../../../shared/miotsu/miotsu-objective-types'
import {
  bindMiotsuObjectiveExecution,
  cancelMiotsuObjectiveExecution,
  pauseMiotsuObjectiveExecution,
  readMiotsuObjectiveExecutionSnapshot,
  resumeMiotsuObjectiveExecution,
  retryMiotsuObjectiveExecutionTask
} from './miotsu-objective-execution-binding'
import { advanceMiotsuObjectiveExecution } from './miotsu-objective-execution-advance'
import type { MiotsuObjectiveExecutionPorts } from './miotsu-objective-execution-ports'

export type {
  MiotsuObjectiveExecutionPorts,
  MiotsuObjectiveMergeRequest
} from './miotsu-objective-execution-ports'

/**
 * Binds one started objective revision to the existing orchestration Run, evaluates issue-level
 * completion gates and exposes the objective's pause/resume/retry/cancel controls. It creates Tasks
 * and gates in the orchestration store; it never creates a second orchestrator.
 */
export class MiotsuObjectiveExecutor {
  constructor(
    private readonly db: OrchestrationDb,
    private readonly ports: MiotsuObjectiveExecutionPorts = {}
  ) {}

  bind(
    association: MiotsuObjectiveRunAssociation,
    objective: MiotsuObjectiveRecord
  ): MiotsuObjectiveExecutionBindingResult {
    return bindMiotsuObjectiveExecution(this.db, association, objective)
  }

  advance(
    association: MiotsuObjectiveRunAssociation,
    objective: MiotsuObjectiveRecord
  ): Promise<MiotsuObjectiveExecutionAdvance> {
    return advanceMiotsuObjectiveExecution(
      { db: this.db, ports: this.ports },
      association,
      objective
    )
  }

  snapshot(association: MiotsuObjectiveRunAssociation): MiotsuObjectiveExecutionSnapshot {
    return readMiotsuObjectiveExecutionSnapshot(this.db, association)
  }

  pause(
    association: MiotsuObjectiveRunAssociation,
    reason: string,
    actionKey: string = reason
  ): MiotsuObjectiveExecutionSnapshot {
    return pauseMiotsuObjectiveExecution(this.db, association, reason, actionKey)
  }

  resume(
    association: MiotsuObjectiveRunAssociation,
    actionKey = 'resume'
  ): MiotsuObjectiveExecutionSnapshot | null {
    return resumeMiotsuObjectiveExecution(this.db, association, actionKey)
  }

  cancel(
    association: MiotsuObjectiveRunAssociation,
    reason: string,
    actionKey: string = reason
  ): MiotsuObjectiveExecutionSnapshot {
    return cancelMiotsuObjectiveExecution(this.db, association, reason, actionKey)
  }

  retry(
    association: MiotsuObjectiveRunAssociation,
    issueId: number,
    actionKey = `retry:${issueId}`
  ): MiotsuObjectiveExecutionSnapshot | null {
    return retryMiotsuObjectiveExecutionTask(this.db, association, issueId, actionKey)
  }
}
