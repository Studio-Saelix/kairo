import type {
  MiotsuObjectiveFailResult,
  MiotsuObjectiveReleaseResult,
  MiotsuObjectiveSelection
} from '../../../shared/miotsu/miotsu-objective-types'
import { redactMiotsuSecretText } from '../../../shared/miotsu/miotsu-secret-redaction'
import { readMiotsuObjectiveApi } from './miotsu-objective-api'
import {
  failMiotsuObjectiveClaimApi,
  releaseMiotsuObjectiveClaimApi
} from './miotsu-objective-write-api'
import { reconcileMiotsuObjective } from './miotsu-objective-reconcile'
import { revokeForCredentialChange } from './miotsu-objective-intake-operations'
import {
  associationForRun,
  connectionMatches,
  error,
  executionCancelled,
  markFailure,
  markFailureByIdentity,
  markOpenFailure,
  markStopped,
  openMiotsuObjective,
  reconRejection,
  type MiotsuObjectiveRuntime
} from './miotsu-objective-service-context'

/** Releases a pre-start claim; the revision was never consumed and stays available. */
export async function releaseObjectiveClaim(
  runtime: MiotsuObjectiveRuntime,
  args: MiotsuObjectiveSelection & { objective: string; runId: string; reason: string }
): Promise<MiotsuObjectiveReleaseResult> {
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
    if (association.claimState === 'released') {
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
  if (reconciled.phase !== 'pre_start') {
    return error(
      'objective_state',
      'Only a claimed-but-not-started claim may be released; fail a started claim instead.',
      'inactive_claim'
    )
  }
  const released = await releaseMiotsuObjectiveClaimApi(opened.access, {
    objectiveId: association.objectiveId,
    claimId: reconciled.claim.claimId,
    ifMatchVersion: read.etagVersion,
    revision: association.revision,
    graphVersion: association.graphVersion,
    executionRef: association.executionRef,
    reason: redactMiotsuSecretText(args.reason)
  })
  if (!released.ok) {
    markFailure(runtime, association, released.error)
    return released
  }
  const claim = released.objective.claims.find((entry) => entry.claimId === association.claimId)
  const updated = runtime.db.updateMiotsuObjectiveRun(association, {
    objectiveVersion: released.etagVersion ?? released.objective.version,
    objectiveStatus: released.objective.status,
    claimState: claim?.state ?? 'released',
    claimVersion: claim?.version ?? association.claimVersion,
    connectionState: 'connected',
    lastSuccessfulSyncAt: new Date().toISOString(),
    lastError: null
  })
  runtime.db.releaseMiotsuObjectiveLease({ ...association, ownerId: runtime.ownerId })
  return { ok: true, association: updated ?? association, objective: released.objective }
}

/** Explicitly fails a started claim with the current ETag and exact tuple. */
export async function failObjectiveClaim(
  runtime: MiotsuObjectiveRuntime,
  args: MiotsuObjectiveSelection & { objective: string; runId: string; reason: string }
): Promise<MiotsuObjectiveFailResult> {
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
  if (executionCancelled(runtime.db, association)) {
    return error(
      'objective_state',
      'The objective execution was cancelled locally; the claim is not failed remotely.',
      'execution_cancelled'
    )
  }
  const reconciled = reconcileMiotsuObjective(association, read.objective)
  if (!reconciled.ok) {
    if (association.claimState === 'failed') {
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
  if (reconciled.phase !== 'active') {
    return error('objective_state', 'Only a started claim may fail.', 'inactive_claim')
  }
  const failed = await failMiotsuObjectiveClaimApi(opened.access, {
    objectiveId: association.objectiveId,
    claimId: reconciled.claim.claimId,
    ifMatchVersion: read.etagVersion,
    revision: association.revision,
    graphVersion: association.graphVersion,
    executionRef: association.executionRef,
    reason: redactMiotsuSecretText(args.reason)
  })
  if (!failed.ok) {
    markFailure(runtime, association, failed.error)
    return failed
  }
  const claim = failed.objective.claims.find((entry) => entry.claimId === association.claimId)
  const updated = runtime.db.updateMiotsuObjectiveRun(association, {
    objectiveVersion: failed.etagVersion ?? failed.objective.version,
    objectiveStatus: failed.objective.status,
    claimState: claim?.state ?? 'failed',
    claimVersion: claim?.version ?? association.claimVersion,
    connectionState: 'retired',
    lastSuccessfulSyncAt: new Date().toISOString(),
    lastError: null
  })
  runtime.db.releaseMiotsuObjectiveLease({ ...association, ownerId: runtime.ownerId })
  return { ok: true, association: updated ?? association, objective: failed.objective }
}
