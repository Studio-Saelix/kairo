import type {
  MiotsuObjectiveClaimResult,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation,
  MiotsuObjectiveSelection,
  MiotsuObjectiveStartResult
} from '../../../shared/miotsu/miotsu-objective-types'
import { admitMiotsuObjective } from '../../../shared/miotsu/miotsu-objective-scope'
import { claimMiotsuObjectiveApi, readMiotsuObjectiveApi } from './miotsu-objective-api'
import { startMiotsuObjectiveApi } from './miotsu-objective-write-api'
import { reconcileMiotsuObjective } from './miotsu-objective-reconcile'
import {
  error,
  latestAssociation,
  markFailure,
  markFailureByIdentity,
  markStopped,
  openMiotsuObjective,
  reconRejection,
  type MiotsuObjectiveOpened,
  type MiotsuObjectiveRuntime
} from './miotsu-objective-service-context'

/** Claims a revision and adopts its one Kairo Run. It never starts work. REQ-214/REQ-249. */
export async function claimObjective(
  runtime: MiotsuObjectiveRuntime,
  args: MiotsuObjectiveSelection & {
    objective: string
    branch: string
    executionTarget?: 'interactive' | 'ci'
  }
): Promise<MiotsuObjectiveClaimResult> {
  const opened = await openMiotsuObjective(runtime, args, 'claim')
  if (!opened.ok) {
    return opened
  }
  const read = await readMiotsuObjectiveApi(opened.access, args.objective)
  if (!read.ok) {
    return markFailureByIdentity(runtime, opened.connection, args.objective, read.error)
  }
  if (read.objective.objectiveId !== args.objective) {
    return error('invalid_response', 'Miotsu returned a different objective than requested.')
  }
  const admission = admitMiotsuObjective(read.objective, args.executionTarget)
  if (!admission.ok) {
    return error(
      'objective_refused',
      `Kairo refused this objective: ${admission.message}`,
      admission.code
    )
  }
  if (args.branch.trim().length === 0) {
    return error('invalid_request', 'A work branch is required to claim an objective.')
  }
  const latest = latestAssociation(runtime.db, opened.connection, args.objective)
  if (latest !== null && latest.revision > read.objective.revision) {
    return error(
      'objective_state',
      'Kairo holds a newer revision for this objective; re-read before claiming.',
      'revision_superseded'
    )
  }
  const key = {
    installationId: opened.connection.installationId,
    objectiveId: read.objective.objectiveId,
    revision: read.objective.revision
  }
  const existing = runtime.db.getMiotsuObjectiveRun(key)
  let association = runtime.db.adoptMiotsuObjectiveRun({
    ...key,
    apiOrigin: opened.connection.apiOrigin,
    account: opened.connection.account,
    graphVersion: read.objective.document.graphVersion,
    principalId: read.objective.principalId,
    objectiveVersion: read.etagVersion,
    objectiveStatus: read.objective.status,
    executionRef: existing?.executionRef ?? runtime.createExecutionRef(),
    claimKey: existing?.claimKey ?? runtime.createKey(),
    branch: args.branch,
    executionTarget: admission.executionTarget,
    desiredOutcome: read.objective.desiredOutcome
  })
  const previousClaim =
    association.claimId === null
      ? undefined
      : read.objective.claims.find((claim) => claim.claimId === association.claimId)
  const previousState = previousClaim?.state ?? association.claimState
  if (
    previousState !== null &&
    previousState !== 'claimed' &&
    previousState !== 'started' &&
    previousState !== 'stale'
  ) {
    if (previousState !== 'released' && previousState !== 'expired') {
      return error(
        'objective_state',
        `The previous claim is ${previousState}; a released or expired claim is the only pre-start retry.`,
        previousState
      )
    }
    const rotated = runtime.db.updateMiotsuObjectiveRun(key, {
      claimId: null,
      claimKey: runtime.createKey(),
      claimState: null
    })
    if (rotated !== null) {
      association = rotated
    }
  }

  let claimResult = await claimMiotsuObjectiveApi(opened.access, {
    objectiveId: read.objective.objectiveId,
    ifMatchVersion: read.etagVersion,
    idempotencyKey: association.claimKey,
    executionRef: association.executionRef,
    branch: association.branch,
    executionTarget: association.executionTarget
  })
  if (!claimResult.ok && claimResult.error.rejectionCode === 'stale_revision') {
    const reread = await readMiotsuObjectiveApi(opened.access, args.objective)
    if (!reread.ok) {
      return markFailure(runtime, association, reread.error)
    }
    claimResult = await claimMiotsuObjectiveApi(opened.access, {
      objectiveId: reread.objective.objectiveId,
      ifMatchVersion: reread.etagVersion,
      idempotencyKey: association.claimKey,
      executionRef: association.executionRef,
      branch: association.branch,
      executionTarget: association.executionTarget
    })
  }
  if (!claimResult.ok) {
    markFailure(runtime, association, claimResult.error)
    return claimResult
  }
  const claim = claimResult.objective.claims.find((entry) => entry.claimId === claimResult.claimId)
  if (
    claim === undefined ||
    claim.executionRef !== association.executionRef ||
    claimResult.objective.revision !== association.revision ||
    claimResult.objective.objectiveId !== association.objectiveId
  ) {
    return error(
      'invalid_response',
      'The Miotsu claim response does not belong to this execution reference and revision.'
    )
  }
  const updated = runtime.db.updateMiotsuObjectiveRun(key, {
    claimId: claim.claimId,
    objectiveVersion: claimResult.etagVersion ?? read.etagVersion,
    objectiveStatus: claimResult.objective.status,
    claimState: claim.state,
    connectionState: 'connected',
    lastSuccessfulSyncAt: new Date().toISOString(),
    lastError: null
  })
  return {
    ok: true,
    association: updated ?? association,
    objective: claimResult.objective,
    claimId: claim.claimId,
    replayed: claimResult.replayed
  }
}

/**
 * Reads the objective first, confirms the claim is live and ours, then starts it. A replayed
 * claim response is never start authority. REQ-214/REQ-216.
 */
export async function startObjective(
  runtime: MiotsuObjectiveRuntime,
  args: MiotsuObjectiveSelection & { objective: string }
): Promise<MiotsuObjectiveStartResult> {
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
    return error(
      'objective_state',
      'No Kairo Run is associated with that objective; claim it first.'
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
    return error('objective_state', reconciled.message, reconciled.reason)
  }
  if (reconciled.phase === 'active') {
    const updated = runtime.db.updateMiotsuObjectiveRun(association, {
      objectiveVersion: read.etagVersion,
      objectiveStatus: read.objective.status,
      claimState: reconciled.claim.state,
      started: true,
      connectionState: 'connected',
      lastSuccessfulSyncAt: new Date().toISOString(),
      lastError: null
    })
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
    started: true,
    connectionState: 'connected',
    lastSuccessfulSyncAt: new Date().toISOString(),
    lastError: null
  })
  return { ok: true, association: updated ?? association, objective: started.objective, resumed }
}
