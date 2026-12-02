import { randomBytes } from 'node:crypto'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { MiotsuApiTransport } from '../credentials/miotsu-api-client'
import type { MiotsuCredentialStore } from '../credentials/miotsu-credential-store'
import type {
  MiotsuObjectiveCancelClaimResult,
  MiotsuObjectiveClaimResult,
  MiotsuObjectiveCompleteResult,
  MiotsuObjectiveEvidenceResult,
  MiotsuObjectiveFailResult,
  MiotsuObjectiveListFilters,
  MiotsuObjectiveListResult,
  MiotsuObjectiveReadResult,
  MiotsuObjectiveReleaseResult,
  MiotsuObjectiveSelection,
  MiotsuObjectiveStartResult,
  MiotsuObjectiveStatusReportState,
  MiotsuObjectiveStatusResult,
  MiotsuObjectiveSyncResult
} from '../../../shared/miotsu/miotsu-objective-types'
import {
  cancelObjectiveClaim,
  renewActiveObjectiveStatuses,
  syncObjective
} from './miotsu-objective-claim-operations'
import { failObjectiveClaim, releaseObjectiveClaim } from './miotsu-objective-terminal-operations'
import { completeObjective } from './miotsu-objective-completion-operations'
import { reportObjectiveEvidence } from './miotsu-objective-evidence-operations'
import { claimObjective, startObjective } from './miotsu-objective-intake-operations'
import { listObjectives, readObjective } from './miotsu-objective-list-operations'
import type { MiotsuObjectiveRuntime } from './miotsu-objective-service-context'
import { reportObjectiveStatus } from './miotsu-objective-status-operations'

export type MiotsuObjectiveServiceOptions = Readonly<{
  store: MiotsuCredentialStore
  db: OrchestrationDb
  apiTransport?: MiotsuApiTransport
  ownerId?: string
  createExecutionRef?: () => string
  createKey?: () => string
}>

/** The consumer side of Execution Profile v1. All writes go through the pinned API client. */
export class MiotsuObjectiveService {
  private readonly runtime: MiotsuObjectiveRuntime

  constructor(options: MiotsuObjectiveServiceOptions) {
    this.runtime = {
      store: options.store,
      db: options.db,
      ...(options.apiTransport === undefined ? {} : { apiTransport: options.apiTransport }),
      ownerId: options.ownerId ?? randomBytes(16).toString('hex'),
      createExecutionRef:
        options.createExecutionRef ?? (() => `kairo-${randomBytes(16).toString('hex')}`),
      createKey: options.createKey ?? (() => randomBytes(24).toString('base64url'))
    }
  }

  list(
    args: MiotsuObjectiveSelection & MiotsuObjectiveListFilters
  ): Promise<MiotsuObjectiveListResult> {
    return listObjectives(this.runtime, args)
  }

  read(args: MiotsuObjectiveSelection & { objective: string }): Promise<MiotsuObjectiveReadResult> {
    return readObjective(this.runtime, args)
  }

  claim(
    args: MiotsuObjectiveSelection & {
      objective: string
      branch: string
      repository?: string
      executionTarget?: 'interactive' | 'ci'
    }
  ): Promise<MiotsuObjectiveClaimResult> {
    return claimObjective(this.runtime, args)
  }

  start(
    args: MiotsuObjectiveSelection & { objective: string; runId?: string }
  ): Promise<MiotsuObjectiveStartResult> {
    return startObjective(this.runtime, args)
  }

  status(
    args: MiotsuObjectiveSelection & {
      objective: string
      runId: string
      state: MiotsuObjectiveStatusReportState
      message?: string
    }
  ): Promise<MiotsuObjectiveStatusResult> {
    return reportObjectiveStatus(this.runtime, args)
  }

  complete(
    args: MiotsuObjectiveSelection & {
      objective: string
      runId: string
      receiptIds?: readonly string[]
    }
  ): Promise<MiotsuObjectiveCompleteResult> {
    return completeObjective(this.runtime, args)
  }

  evidence(
    args: MiotsuObjectiveSelection & {
      objective: string
      runId: string
      issueId: number
      taskId?: string
    }
  ): Promise<MiotsuObjectiveEvidenceResult> {
    return reportObjectiveEvidence(this.runtime, args)
  }

  cancelClaim(
    args: MiotsuObjectiveSelection & { objective: string; runId: string; reason: string }
  ): Promise<MiotsuObjectiveCancelClaimResult> {
    return cancelObjectiveClaim(this.runtime, args)
  }

  release(
    args: MiotsuObjectiveSelection & { objective: string; runId: string; reason: string }
  ): Promise<MiotsuObjectiveReleaseResult> {
    return releaseObjectiveClaim(this.runtime, args)
  }

  fail(
    args: MiotsuObjectiveSelection & { objective: string; runId: string; reason: string }
  ): Promise<MiotsuObjectiveFailResult> {
    return failObjectiveClaim(this.runtime, args)
  }

  sync(
    args: MiotsuObjectiveSelection & { objective: string; runId?: string }
  ): Promise<MiotsuObjectiveSyncResult> {
    return syncObjective(this.runtime, args)
  }

  renewActiveStatuses(): Promise<void> {
    return renewActiveObjectiveStatuses(this.runtime)
  }
}
