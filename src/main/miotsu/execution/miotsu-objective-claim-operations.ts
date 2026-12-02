import type {
  MiotsuObjectiveCancelClaimResult,
  MiotsuObjectiveSelection,
  MiotsuObjectiveSyncResult
} from '../../../shared/miotsu/miotsu-objective-types'
import { redactMiotsuSecretText } from '../../../shared/miotsu/miotsu-secret-redaction'
import { readMiotsuObjectiveApi } from './miotsu-objective-api'
import { cancelMiotsuObjectiveClaimApi } from './miotsu-objective-write-api'
import { reconcileMiotsuObjective } from './miotsu-objective-reconcile'
import { revokeForCredentialChange, startObjective } from './miotsu-objective-intake-operations'
import { reportObjectiveStatus } from './miotsu-objective-status-operations'
import {
  associationForRun,
  connectionMatches,
  error,
  executionCancelled,
  latestAssociation,
  markFailure,
  markFailureByIdentity,
  markOpenFailure,
  markStopped,
  openMiotsuObjective,
  reconRejection,
  type MiotsuObjectiveRuntime
} from './miotsu-objective-service-context'

export async function cancelObjectiveClaim(
  runtime: MiotsuObjectiveRuntime,
  args: MiotsuObjectiveSelection & { objective: string; runId: string; reason: string }
): Promise<MiotsuObjectiveCancelClaimResult> {
  const opened = await openMiotsuObjective(runtime, args, 'claim')
  if (!opened.ok) {
    return markOpenFailure(runtime, args, opened.error)
  }
  const read = await readMiotsuObjectiveApi(opened.access, args.objective)
  if (!read.ok) {
    return markFailureByIdentity(runtime, opened.connection, args.objective, read.error)
  }
  const association = associationForRun(runtime, opened.connection, args.objective, args.runId)
  if (association === null) {
    return error('objective_state', 'That Run does not own this objective.', 'run_mismatch')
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
  runtime.db.releaseMiotsuObjectiveLease({ ...association, ownerId: runtime.ownerId })
  return { ok: true, association: updated ?? association, objective: cancelled.objective }
}

export async function syncObjective(
  runtime: MiotsuObjectiveRuntime,
  args: MiotsuObjectiveSelection & { objective: string; runId?: string }
): Promise<MiotsuObjectiveSyncResult> {
  const opened = await openMiotsuObjective(runtime, args, 'read')
  if (!opened.ok) {
    return markOpenFailure(runtime, args, opened.error)
  }
  const read = await readMiotsuObjectiveApi(opened.access, args.objective)
  if (!read.ok) {
    return markFailureByIdentity(runtime, opened.connection, args.objective, read.error)
  }
  const association =
    args.runId === undefined
      ? latestAssociation(runtime.db, opened.connection, args.objective)
      : associationForRun(runtime, opened.connection, args.objective, args.runId)
  if (association === null) {
    return error('objective_state', 'No Kairo Run is associated with that objective.')
  }
  if (!connectionMatches(association, opened.connection, opened.access)) {
    return revokeForCredentialChange(runtime, association)
  }
  const reconciled = reconcileMiotsuObjective(association, read.objective)
  if (!reconciled.ok) {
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
export async function renewActiveObjectiveStatuses(runtime: MiotsuObjectiveRuntime): Promise<void> {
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
          await runtime.advanceExecution?.(status.association, status.objective)
        }
        continue
      }
      if (status.error.detail !== 'inactive_claim') {
        continue
      }
      // A stale claim resumes only as the same credential and execution reference.
      await startObjective(runtime, selection)
    } catch {
      // A transient failure is retried on the next tick; one association never stops the loop.
    }
  }
}
