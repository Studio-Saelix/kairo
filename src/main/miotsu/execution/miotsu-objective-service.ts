import { randomBytes } from 'node:crypto'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { MiotsuApiTransport } from '../credentials/miotsu-api-client'
import type { MiotsuCredentialStore } from '../credentials/miotsu-credential-store'
import type {
  MiotsuObjectiveCancelClaimResult,
  MiotsuObjectiveClaimResult,
  MiotsuObjectiveCompleteResult,
  MiotsuObjectiveEvidenceResult,
  MiotsuObjectiveExecutionSnapshot,
  MiotsuObjectiveFailResult,
  MiotsuObjectiveListFilters,
  MiotsuObjectiveListResult,
  MiotsuObjectiveReadResult,
  MiotsuObjectiveReleaseResult,
  MiotsuObjectiveRunAssociation,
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
import {
  MiotsuObjectiveExecutor,
  type MiotsuObjectiveExecutionPorts
} from './miotsu-objective-executor'
import type { MiotsuObjectiveRuntime } from './miotsu-objective-service-context'
import type { WorkerStopReceipt } from '../../../shared/orchestration/workers/orchestration-worker-stop-receipt'
import { KAIRO_OBJECTIVE_EXECUTION_CAPABILITIES } from './miotsu-objective-execution-constraints'
import { selectionOf } from './miotsu-objective-run-selection'
import { transitionIssueThrough } from './miotsu-objective-issue-transition-adapter'
import { reportObjectiveStatus } from './miotsu-objective-status-operations'
import {
  executionSnapshotOf,
  fenceRunExecution,
  stopRunExecution
} from './miotsu-objective-execution-stop'

export type MiotsuObjectiveAdvanceRouter = (a: MiotsuObjectiveRunAssociation) => Promise<unknown>

export type MiotsuObjectiveServiceOptions = Readonly<{
  store: MiotsuCredentialStore
  db: OrchestrationDb
  apiTransport?: MiotsuApiTransport
  ownerId?: string
  createExecutionRef?: () => string
  createKey?: () => string
  execution?: MiotsuObjectiveExecutionPorts
  transitionIssue?: MiotsuObjectiveRuntime['transitionIssue']
  stopWorker?: (dispatchId: string) => Promise<WorkerStopReceipt>
}>

/** The consumer side of Execution Profile v1. All writes go through the pinned API client. */
export class MiotsuObjectiveService {
  private readonly runtime: MiotsuObjectiveRuntime
  private readonly stopWorker?: (dispatchId: string) => Promise<WorkerStopReceipt>
  /** Set by the build engine so the scheduler submits its advance through the job mailbox. */
  advanceRouter?: MiotsuObjectiveAdvanceRouter
  readonly executor: MiotsuObjectiveExecutor

  constructor(options: MiotsuObjectiveServiceOptions) {
    this.stopWorker = options.stopWorker
    const execution: MiotsuObjectiveExecutionPorts = {
      ...options.execution,
      reportStatus:
        options.execution?.reportStatus ??
        ((input) =>
          reportObjectiveStatus(this.runtime, {
            ...selectionOf(input.association),
            objective: input.objective.objectiveId,
            runId: input.association.runId,
            state: input.state,
            message: input.message
          })),
      reportEvidence:
        options.execution?.reportEvidence ??
        ((input) =>
          reportObjectiveEvidence(this.runtime, {
            ...selectionOf(input.association),
            objective: input.objective.objectiveId,
            runId: input.association.runId,
            issueId: input.issueId,
            ...(input.taskId === undefined ? {} : { taskId: input.taskId })
          }).then((result) =>
            result.ok
              ? { ok: true as const }
              : { ok: false as const, error: { message: result.error.message } }
          )),
      transitionIssue:
        options.execution?.transitionIssue ?? transitionIssueThrough(() => this.runtime),
      reportUnsupported:
        options.execution?.reportUnsupported ??
        ((input) =>
          failObjectiveClaim(this.runtime, {
            ...selectionOf(input.association),
            objective: input.objective.objectiveId,
            runId: input.association.runId,
            reason: `unsupported_capability: ${input.message}`
          })),
      completeObjective:
        options.execution?.completeObjective ??
        (async (input) => {
          const result = await completeObjective(this.runtime, {
            ...selectionOf(input.association),
            objective: input.objective.objectiveId,
            runId: input.association.runId,
            receiptIds: input.receiptIds
          })
          return result.ok
            ? { ok: true as const }
            : { ok: false as const, error: { message: result.error.message } }
        })
    }
    const executor = new MiotsuObjectiveExecutor(options.db, execution)
    this.executor = executor
    this.runtime = {
      store: options.store,
      db: options.db,
      ...(options.apiTransport === undefined ? {} : { apiTransport: options.apiTransport }),
      ownerId: options.ownerId ?? randomBytes(16).toString('hex'),
      ownerIdExplicit: options.ownerId !== undefined,
      executionCapabilities:
        options.execution?.capabilities ?? KAIRO_OBJECTIVE_EXECUTION_CAPABILITIES,
      createExecutionRef:
        options.createExecutionRef ?? (() => `kairo-${randomBytes(16).toString('hex')}`),
      createKey: options.createKey ?? (() => randomBytes(24).toString('base64url')),
      bindExecution: (association, objective) => executor.bind(association, objective),
      advanceExecution: (association, objective) => executor.advance(association, objective),
      transitionIssue: options.transitionIssue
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
      expectedRevision?: number
      expectedGraphVersion?: string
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

  pauseExecution(args: { objective: string; runId: string; reason: string; actionKey?: string }) {
    const association = this.associationFor(args.runId, args.objective)
    return association === null
      ? null
      : this.executor.pause(association, args.reason, args.actionKey ?? args.reason)
  }

  resumeExecution(args: { objective: string; runId: string; actionKey?: string }) {
    const association = this.associationFor(args.runId, args.objective)
    return association === null ? null : this.executor.resume(association, args.actionKey)
  }

  retryExecutionTask(args: {
    objective: string
    runId: string
    issueId: number
    actionKey?: string
  }) {
    const association = this.associationFor(args.runId, args.objective)
    return association === null
      ? null
      : this.executor.retry(association, args.issueId, args.actionKey ?? `retry:${args.issueId}`)
  }

  /** Stops every local dispatch first; the claim is cancelled only once no worker can still write. */
  async cancelExecution(
    args: MiotsuObjectiveSelection & {
      objective: string
      runId: string
      reason: string
      actionKey?: string
    }
  ): Promise<MiotsuObjectiveCancelClaimResult> {
    try {
      await this.stopExecution({
        objective: args.objective,
        runId: args.runId,
        reason: args.reason,
        ...(args.actionKey === undefined ? {} : { actionKey: args.actionKey })
      })
    } catch (error) {
      return {
        ok: false,
        error: {
          code: 'execution_unavailable',
          message: `Kairo could not stop the running objective workers: ${
            error instanceof Error ? error.message : String(error)
          }`
        }
      }
    }
    return cancelObjectiveClaim(this.runtime, args)
  }

  /** Fast fence: no worker waits, so a cancel can mark the Run before the job queue drains. */
  fenceExecution(args: { objective: string; runId: string; reason: string; actionKey?: string }) {
    const association = this.associationFor(args.runId, args.objective)
    return association === null
      ? null
      : fenceRunExecution(this.executor, association, args.runId, args.reason, args.actionKey)
  }

  /** Fence first, then request every launched Dispatch to stop; a failed stop stays retryable. */
  async stopExecution(args: {
    objective: string
    runId: string
    reason: string
    actionKey?: string
  }) {
    const association = this.associationFor(args.runId, args.objective)
    return association === null
      ? null
      : stopRunExecution(
          this.runtime.db,
          this.executor,
          this.stopWorker,
          association,
          args.runId,
          args.reason,
          args.actionKey
        )
  }

  executionSnapshot(args: {
    objective: string
    runId: string
  }): MiotsuObjectiveExecutionSnapshot | null {
    const association = this.associationFor(args.runId, args.objective)
    return association === null ? null : executionSnapshotOf(this.runtime.db, association)
  }

  private associationFor(runId: string, objectiveId: string) {
    const association = this.runtime.db.getMiotsuObjectiveRunByRunId(runId)
    return association !== null && association.objectiveId === objectiveId ? association : null
  }

  renewActiveStatuses(): Promise<void> {
    return renewActiveObjectiveStatuses(this.runtime, this.advanceRouter)
  }
}
