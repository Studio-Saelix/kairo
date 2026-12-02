import type {
  MiotsuObjectiveCancelClaimResult,
  MiotsuObjectiveSelection,
  MiotsuObjectiveSyncResult
} from '../../../shared/miotsu/miotsu-objective-types'
import { readMiotsuObjectiveApi } from './miotsu-objective-api'
import { cancelMiotsuObjectiveClaimApi } from './miotsu-objective-write-api'
import { reconcileMiotsuObjective } from './miotsu-objective-reconcile'
import { reportObjectiveStatus } from './miotsu-objective-status-operations'
import {
  error,
  latestAssociation,
  markFailure,
  markFailureByIdentity,
  markStopped,
  openMiotsuObjective,
  reconRejection,
  type MiotsuObjectiveRuntime
} from './miotsu-objective-service-context'

export async function cancelObjectiveClaim(
  runtime: MiotsuObjectiveRuntime,
  args: MiotsuObjectiveSelection & { objective: string; reason: string }
): Promise<MiotsuObjectiveCancelClaimResult> {
  const opened = await openMiotsuObjective(runtime, args, 'claim')
  if (!opened.ok) {
    return opened
  }
  const read = await readMiotsuObjectiveApi(opened.access, args.objective)
  if (!read.ok) {
    return markFailureByIdentity(runtime, opened.connection, args.objective, read.error)
  }
  const association = latestAssociation(runtime.db, opened.connection, args.objective)
  if (association === null) {
    return error('objective_state', 'No Kairo Run is associated with that objective.')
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
    return error('objective_state', reconciled.message, reconciled.reason)
  }
  const cancelled = await cancelMiotsuObjectiveClaimApi(opened.access, {
    objectiveId: association.objectiveId,
    claimId: reconciled.claim.claimId,
    ifMatchVersion: read.etagVersion,
    revision: association.revision,
    graphVersion: association.graphVersion,
    executionRef: association.executionRef,
    reason: args.reason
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
    connectionState: 'retired',
    lastSuccessfulSyncAt: new Date().toISOString(),
    lastError: null
  })
  return { ok: true, association: updated ?? association, objective: cancelled.objective }
}

export async function syncObjective(
  runtime: MiotsuObjectiveRuntime,
  args: MiotsuObjectiveSelection & { objective: string }
): Promise<MiotsuObjectiveSyncResult> {
  const opened = await openMiotsuObjective(runtime, args, 'read')
  if (!opened.ok) {
    return opened
  }
  const read = await readMiotsuObjectiveApi(opened.access, args.objective)
  if (!read.ok) {
    return markFailureByIdentity(runtime, opened.connection, args.objective, read.error)
  }
  const association = latestAssociation(runtime.db, opened.connection, args.objective)
  if (association === null) {
    return error('objective_state', 'No Kairo Run is associated with that objective.')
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
    connectionState: 'connected',
    lastSuccessfulSyncAt: new Date().toISOString(),
    lastError: null
  })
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
    if (association.claimState !== 'started') {
      continue
    }
    await reportObjectiveStatus(runtime, {
      installationId: association.installationId,
      apiOrigin: association.apiOrigin,
      account: association.account,
      objective: association.objectiveId,
      state: association.lastReportedState ?? 'executing'
    })
  }
}
