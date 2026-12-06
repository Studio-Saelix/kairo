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
import {
  openMiotsuObjective,
  type MiotsuObjectiveRuntime
} from './miotsu-objective-service-context'
import { KAIRO_OBJECTIVE_EXECUTION_CAPABILITIES } from './miotsu-objective-execution-constraints'
import { transitionCompletedObjectiveIssue } from './miotsu-objective-issue-transition'
import { reportObjectiveStatus } from './miotsu-objective-status-operations'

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
}>

/** The consumer side of Execution Profile v1. All writes go through the pinned API client. */
export class MiotsuObjectiveService {
  private readonly runtime: MiotsuObjectiveRuntime
  /** Set by the build engine so the scheduler submits its advance through the job mailbox. */
  advanceRouter?: MiotsuObjectiveAdvanceRouter
  readonly executor: MiotsuObjectiveExecutor

  constructor(options: MiotsuObjectiveServiceOptions) {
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
        options.execution?.transitionIssue ??
        (async (input) => {
          const opened = await openMiotsuObjective(
            this.runtime,
            selectionOf(input.association),
            'read'
          )
          if (!opened.ok) {
            return { ok: false as const, message: opened.error.message }
          }
          const transition =
            this.runtime.transitionIssue ??
            ((request) =>
              transitionCompletedObjectiveIssue(request.access, {
                issueId: request.issueId,
                principalId: request.principalId
              }))
          return transition({
            access: opened.access,
            issueId: input.issueId,
            principalId: input.principalId
          })
        }),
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

  /** Cancels the claim through the profile and stops every later local dispatch and write. */
  async cancelExecution(
    args: MiotsuObjectiveSelection & {
      objective: string
      runId: string
      reason: string
      actionKey?: string
    }
  ): Promise<MiotsuObjectiveCancelClaimResult> {
    const association = this.associationFor(args.runId, args.objective)
    if (association !== null) {
      this.executor.cancel(association, args.reason, args.actionKey ?? `cancel:${args.runId}`)
    }
    return cancelObjectiveClaim(this.runtime, args)
  }

  /** Miotsu already ended the objective; stop local work without a second claim write. */
  stopExecution(args: { objective: string; runId: string; reason: string; actionKey?: string }) {
    const association = this.associationFor(args.runId, args.objective)
    return association === null
      ? null
      : this.executor.cancel(association, args.reason, args.actionKey ?? `stop:${args.runId}`)
  }

  executionSnapshot(args: {
    objective: string
    runId: string
  }): MiotsuObjectiveExecutionSnapshot | null {
    const association = this.associationFor(args.runId, args.objective)
    return association === null
      ? null
      : this.runtime.db.getMiotsuObjectiveExecutionSnapshot({
          installationId: association.installationId,
          apiOrigin: association.apiOrigin,
          account: association.account,
          objectiveId: association.objectiveId,
          revision: association.revision,
          runId: association.runId,
          graphVersion: association.graphVersion
        })
  }

  private associationFor(runId: string, objectiveId: string) {
    const association = this.runtime.db.getMiotsuObjectiveRunByRunId(runId)
    return association !== null && association.objectiveId === objectiveId ? association : null
  }

  renewActiveStatuses(): Promise<void> {
    return renewActiveObjectiveStatuses(this.runtime, this.advanceRouter)
  }
}

function selectionOf(association: MiotsuObjectiveRunAssociation): {
  installationId: string
  apiOrigin: string
  account: string
} {
  return {
    installationId: association.installationId,
    apiOrigin: association.apiOrigin,
    account: association.account
  }
}
