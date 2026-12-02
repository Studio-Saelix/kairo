import type {
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation,
  MiotsuObjectiveSelection,
  MiotsuObjectiveStartResult
} from '../../../shared/miotsu/miotsu-objective-types'
import { readMiotsuObjectiveApi } from './miotsu-objective-api'
import { startMiotsuObjectiveApi } from './miotsu-objective-write-api'
import { reconcileMiotsuObjective } from './miotsu-objective-reconcile'
import {
  associationForRun,
  connectionMatches,
  error,
  latestAssociation,
  markFailure,
  markFailureByIdentity,
  markOpenFailure,
  markStopped,
  openMiotsuObjective,
  reconRejection,
  type MiotsuObjectiveOpened,
  type MiotsuObjectiveRuntime
} from './miotsu-objective-service-context'

/**
 * Reads the objective first, confirms the claim is live and ours, then starts it. A replayed
 * claim response is never start authority. REQ-214/REQ-216.
 */
export async function startObjective(
  runtime: MiotsuObjectiveRuntime,
  args: MiotsuObjectiveSelection & { objective: string; runId?: string }
): Promise<MiotsuObjectiveStartResult> {
  const opened = await openMiotsuObjective(runtime, args, 'claim')
  if (!opened.ok) {
    return markOpenFailure(runtime, args, opened.error)
  }
  const read = await readMiotsuObjectiveApi(opened.access, args.objective)
  if (!read.ok) {
    return markFailureByIdentity(runtime, opened.connection, args.objective, read.error)
  }
  const association = resolveAssociation(runtime, opened, args.objective, args.runId)
  if (association === null) {
    return error(
      'objective_state',
      'No Kairo Run is associated with that objective; claim it and name its run first.'
    )
  }
  if (!connectionMatches(association, opened.connection, opened.access)) {
    return revokeForCredentialChange(runtime, association)
  }
  if (!acquireOwnerLease(runtime, association)) {
    return error(
      'objective_state',
      'Another execution owner holds this claim; only one Run may start or recover it.',
      'execution_owner_conflict'
    )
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
    runtime.db.releaseMiotsuObjectiveLease({ ...association, ownerId: runtime.ownerId })
    return error('objective_state', reconciled.message, reconciled.reason)
  }
  if (reconciled.phase === 'active') {
    const updated = runtime.db.updateMiotsuObjectiveRun(association, {
      objectiveVersion: read.etagVersion,
      objectiveStatus: read.objective.status,
      claimState: reconciled.claim.state,
      claimVersion: reconciled.claim.version,
      consumerId: reconciled.claim.consumerId,
      started: true,
      connectionState: 'connected',
      lastSuccessfulSyncAt: new Date().toISOString(),
      lastError: null
    })
    runtime.bindExecution?.(updated ?? association, read.objective)
    return {
      ok: true,
      association: updated ?? association,
      objective: read.objective,
      resumed: false
    }
  }
  return startWithCurrentRead(
    runtime,
    opened,
    association,
    read,
    reconciled.claim.claimId,
    reconciled.phase === 'resume'
  )
}

function resolveAssociation(
  runtime: MiotsuObjectiveRuntime,
  opened: MiotsuObjectiveOpened,
  objectiveId: string,
  runId: string | undefined
): MiotsuObjectiveRunAssociation | null {
  return runId === undefined
    ? latestAssociation(runtime.db, opened.connection, objectiveId)
    : associationForRun(runtime, opened.connection, objectiveId, runId)
}

export function acquireOwnerLease(
  runtime: MiotsuObjectiveRuntime,
  association: MiotsuObjectiveRunAssociation
): boolean {
  return runtime.db.acquireMiotsuObjectiveLease({
    installationId: association.installationId,
    apiOrigin: association.apiOrigin,
    account: association.account,
    objectiveId: association.objectiveId,
    revision: association.revision,
    ownerRunId: runtime.ownerId,
    leaseToken: runtime.createKey(),
    nowMs: Date.now(),
    ttlMs: 30 * 60 * 1000
  })
}

export function revokeForCredentialChange(
  runtime: MiotsuObjectiveRuntime,
  association: MiotsuObjectiveRunAssociation
): { ok: false; error: { code: 'reauth_required'; message: string; detail: string } } {
  runtime.db.updateMiotsuObjectiveRun(association, {
    connectionState: 'reauth_required',
    lastError: 'The connected credential changed; the pinned claim is no longer writable.'
  })
  return {
    ok: false,
    error: {
      code: 'reauth_required',
      message: 'The connected Miotsu credential changed; reconnect it before writing.',
      detail: 'credential_changed'
    }
  }
}

async function startWithCurrentRead(
  runtime: MiotsuObjectiveRuntime,
  opened: MiotsuObjectiveOpened,
  association: MiotsuObjectiveRunAssociation,
  read: { objective: MiotsuObjectiveRecord; etagVersion: number },
  claimId: string,
  resumed: boolean
): Promise<MiotsuObjectiveStartResult> {
  const started = await startMiotsuObjectiveApi(opened.access, {
    objectiveId: association.objectiveId,
    claimId,
    ifMatchVersion: read.etagVersion,
    revision: association.revision,
    graphVersion: association.graphVersion,
    executionRef: association.executionRef
  })
  if (!started.ok) {
    if (started.error.rejectionCode === 'stale_revision') {
      const reread = await readMiotsuObjectiveApi(opened.access, association.objectiveId)
      if (!reread.ok) {
        return markFailure(runtime, association, reread.error)
      }
      const retry = reconcileMiotsuObjective(association, reread.objective)
      if (!retry.ok) {
        return error(
          'objective_state',
          'The objective changed before start and the claim is no longer live.'
        )
      }
      return startWithCurrentRead(
        runtime,
        opened,
        association,
        reread,
        retry.claim.claimId,
        retry.phase === 'resume'
      )
    }
    markFailure(runtime, association, started.error)
    return started
  }
  const startedClaim = started.objective.claims.find((entry) => entry.claimId === claimId)
  if (startedClaim === undefined || startedClaim.state !== 'started') {
    return error('invalid_response', 'Miotsu accepted start but did not return the started claim.')
  }
  const updated = runtime.db.updateMiotsuObjectiveRun(association, {
    objectiveVersion: started.etagVersion ?? read.etagVersion,
    objectiveStatus: started.objective.status,
    claimState: startedClaim.state,
    claimVersion: startedClaim.version,
    consumerId: startedClaim.consumerId,
    started: true,
    connectionState: 'connected',
    lastSuccessfulSyncAt: new Date().toISOString(),
    lastError: null
  })
  runtime.bindExecution?.(updated ?? association, started.objective)
  return { ok: true, association: updated ?? association, objective: started.objective, resumed }
}
