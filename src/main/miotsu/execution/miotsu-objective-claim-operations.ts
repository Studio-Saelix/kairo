import type {
  MiotsuObjectiveCancelClaimResult,
  MiotsuObjectiveRunAssociation,
  MiotsuObjectiveSelection,
  MiotsuObjectiveSyncResult
} from '../../../shared/miotsu/miotsu-objective-types'
import { redactMiotsuSecretText } from '../../../shared/miotsu/miotsu-secret-redaction'
import { readMiotsuObjectiveApi } from './miotsu-objective-api'
import { cancelMiotsuObjectiveClaimApi } from './miotsu-objective-write-api'
import { reconcileMiotsuObjective } from './miotsu-objective-reconcile'
import { revokeForCredentialChange, startObjective } from './miotsu-objective-intake-operations'
import { reportObjectiveStatus } from './miotsu-objective-status-operations'
import { retryAcceptedObjectiveCompletion } from './miotsu-objective-completion-transition'
import {
  connectionMatches,
  error,
  executionCancelled,
  latestAssociation,
  markFailure,
  markFailureByIdentity,
  markOpenFailure,
  markStopped,
  openMiotsuObjective,
  pinnedAssociation,
  reconRejection,
  resolvedOwnerId,
  selectionOf,
  type MiotsuObjectiveRuntime
} from './miotsu-objective-service-context'

export async function cancelObjectiveClaim(
  runtime: MiotsuObjectiveRuntime,
  args: MiotsuObjectiveSelection & { objective: string; runId: string; reason: string }
): Promise<MiotsuObjectiveCancelClaimResult> {
  const association = pinnedAssociation(runtime, args, args.objective, args.runId)
  if (association === null) {
    return error('objective_state', 'That Run does not own this objective.', 'run_mismatch')
  }
  // Retiring the association locally first makes pause/cancel take effect even if Miotsu fails.
  runtime.db.updateMiotsuObjectiveExecutionControl(
    {
      installationId: association.installationId,
      apiOrigin: association.apiOrigin,
      account: association.account,
      objectiveId: association.objectiveId,
      revision: association.revision
    },
    {
      cancelled: true,
      paused: true,
      cancelReason: redactMiotsuSecretText(args.reason),
      pauseReason: redactMiotsuSecretText(args.reason),
      outcome: 'cancelled',
      outcomeReason: redactMiotsuSecretText(args.reason)
    }
  )
  const opened = await openMiotsuObjective(runtime, selectionOf(association), 'claim')
  if (!opened.ok) {
    return markOpenFailure(runtime, args, opened.error, association)
  }
  const read = await readMiotsuObjectiveApi(opened.access, args.objective)
  if (!read.ok) {
    return markFailure(runtime, association, read.error)
  }
  if (!connectionMatches(association, opened.connection, opened.access)) {
    return revokeForCredentialChange(runtime, association)
  }
  const reconciled = reconcileMiotsuObjective(association, read.objective)
  if (!reconciled.ok) {
    if (association.claimState === 'cancelled') {
      return { ok: true, association, objective: read.objective }
    }
    markStopped(
      runtime,
      association,
      read.objective,
      reconRejection(reconciled.reason),
      reconciled.message
    )
    return error('objective_state', reconciled.message, reconciled.reason)
  }
  const cancelled = await cancelMiotsuObjectiveClaimApi(opened.access, {
    objectiveId: association.objectiveId,
    claimId: reconciled.claim.claimId,
    ifMatchVersion: read.etagVersion,
    revision: association.revision,
    graphVersion: association.graphVersion,
    executionRef: association.executionRef,
    reason: redactMiotsuSecretText(args.reason)
  })
  if (!cancelled.ok) {
    markFailure(runtime, association, cancelled.error)
    return cancelled
  }
  const claim = cancelled.objective.claims.find((entry) => entry.claimId === association.claimId)
  const updated = runtime.db.updateMiotsuObjectiveRun(association, {
    objectiveVersion: cancelled.etagVersion ?? cancelled.objective.version,
    objectiveStatus: cancelled.objective.status,
    claimState: claim?.state ?? 'cancelled',
    claimVersion: claim?.version ?? association.claimVersion,
    connectionState: 'retired',
    lastSuccessfulSyncAt: new Date().toISOString(),
    lastError: null
  })
  runtime.db.releaseMiotsuObjectiveLease({
    ...association,
    ownerId: resolvedOwnerId(runtime, association)
  })
  return { ok: true, association: updated ?? association, objective: cancelled.objective }
}

export async function syncObjective(
  runtime: MiotsuObjectiveRuntime,
  args: MiotsuObjectiveSelection & { objective: string; runId?: string }
): Promise<MiotsuObjectiveSyncResult> {
  const pinned =
    args.runId === undefined ? null : pinnedAssociation(runtime, args, args.objective, args.runId)
  if (args.runId !== undefined && pinned === null) {
    return error('objective_state', 'That Run does not own this objective.', 'run_mismatch')
  }
  const opened = await openMiotsuObjective(
    runtime,
    pinned === null ? args : selectionOf(pinned),
    'read'
  )
  if (!opened.ok) {
    return markOpenFailure(runtime, args, opened.error, pinned)
  }
  const read = await readMiotsuObjectiveApi(opened.access, args.objective)
  if (!read.ok) {
    return pinned === null
      ? markFailureByIdentity(runtime, opened.connection, args.objective, read.error)
      : markFailure(runtime, pinned, read.error)
  }
  const association = pinned ?? latestAssociation(runtime.db, opened.connection, args.objective)
  if (association === null) {
    return error('objective_state', 'No Kairo Run is associated with that objective.')
  }
  if (!connectionMatches(association, opened.connection, opened.access)) {
    return revokeForCredentialChange(runtime, association)
  }
  const reconciled = reconcileMiotsuObjective(association, read.objective)
  if (!reconciled.ok) {
    if (
      reconciled.reason === 'completed' &&
      read.objective.revision === association.revision &&
      read.objective.document.graphVersion === association.graphVersion
    ) {
      const retried = await retryAcceptedObjectiveCompletion({
        runtime,
        opened,
        association,
        objective: read.objective,
        etagVersion: read.etagVersion
      })
      if (retried !== null) {
        return retried.ok
          ? {
              ok: true,
              association: retried.association,
              objective: retried.objective,
              action: 'stopped'
            }
          : retried
      }
    }
    markStopped(
      runtime,
      association,
      read.objective,
      reconRejection(reconciled.reason),
      reconciled.message
    )
    return { ok: true, association, objective: read.objective, action: 'stopped' }
  }
  const updated = runtime.db.updateMiotsuObjectiveRun(association, {
    objectiveVersion: read.etagVersion,
    objectiveStatus: read.objective.status,
    claimState: reconciled.claim.state,
    claimVersion: reconciled.claim.version,
    consumerId: reconciled.claim.consumerId,
    connectionState: 'connected',
    lastSuccessfulSyncAt: new Date().toISOString(),
    lastError: null
  })
  if (reconciled.phase === 'active') {
    runtime.bindExecution?.(updated ?? association, read.objective)
  }
  return {
    ok: true,
    association: updated ?? association,
    objective: read.objective,
    action: reconciled.phase === 'active' ? 'execute' : 'resume'
  }
}

/** Lease renewal for every non-retired association; safe to call on a timer. */
export async function renewActiveObjectiveStatuses(
  runtime: MiotsuObjectiveRuntime,
  advanceOverride?: (association: MiotsuObjectiveRunAssociation) => Promise<unknown>
): Promise<void> {
  for (const association of runtime.db.listActiveMiotsuObjectiveRuns()) {
    if (!association.started && association.claimState !== 'stale') {
      continue
    }
    if (executionCancelled(runtime.db, association)) {
      continue
    }
    const selection = {
      installationId: association.installationId,
      apiOrigin: association.apiOrigin,
      account: association.account,
      objective: association.objectiveId,
      runId: association.runId
    }
    try {
      const status = await reportObjectiveStatus(runtime, {
        ...selection,
        state: association.lastReportedState ?? 'executing'
      })
      if (status.ok) {
        if (status.association.started) {
          await (advanceOverride?.(status.association) ??
            runtime.advanceExecution?.(status.association, status.objective))
        }
        continue
      }
      if (status.error.detail !== 'inactive_claim') {
        continue
      }
      // A stale claim resumes only as the same credential and execution reference. Advance in
      // the same tick: the resume is not a reason to leave the gate unevaluated for an interval.
      const resumed = await startObjective(runtime, selection)
      if (resumed.ok && resumed.association.started) {
        await (advanceOverride?.(resumed.association) ??
          runtime.advanceExecution?.(resumed.association, resumed.objective))
      }
    } catch {
      // A transient failure is retried on the next tick; one association never stops the loop.
    }
  }
}
