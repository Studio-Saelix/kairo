import type {
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation,
  MiotsuObjectiveSelection,
  MiotsuObjectiveStartResult
} from '../../../shared/miotsu/miotsu-objective-types'
import { readMiotsuObjectiveApi } from './miotsu-objective-api'
import { startMiotsuObjectiveApi } from './miotsu-objective-write-api'
import { checkMiotsuObjectiveExecutable } from './miotsu-objective-execution-constraints'
import { checkObjectiveTransitionCapability } from './miotsu-objective-issue-transition'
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
  pinnedAssociation,
  reconRejection,
  resolvedOwnerId,
  selectionOf,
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
  const pinned =
    args.runId === undefined ? null : pinnedAssociation(runtime, args, args.objective, args.runId)
  if (args.runId !== undefined && pinned === null) {
    return error('objective_state', 'That Run does not own this objective.', 'run_mismatch')
  }
  const opened = await openMiotsuObjective(
    runtime,
    pinned === null ? args : selectionOf(pinned),
    'claim'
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
  const association = pinned ?? resolveAssociation(runtime, opened, args.objective, args.runId)
  if (association === null) {
    return error(
      'objective_state',
      'No Kairo Run is associated with that objective; claim it and name its run first.'
    )
  }
  if (!connectionMatches(association, opened.connection, opened.access)) {
    return revokeForCredentialChange(runtime, association)
  }
  const executable = checkMiotsuObjectiveExecutable(
    read.objective,
    association.branch,
    runtime.executionCapabilities
  )
  if (!executable.ok) {
    return error('unsupported_capability', executable.message, executable.code)
  }
  const transition = checkObjectiveTransitionCapability({
    scopes: opened.connection.scopes,
    planningProfilePresent:
      opened.connection.manifest.profiles?.some((profile) => profile.id === 'planning') ?? false
  })
  if (!transition.ok) {
    return error('unsupported_capability', transition.message, transition.code)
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
    runtime.db.releaseMiotsuObjectiveLease({
      ...association,
      ownerId: resolvedOwnerId(runtime, association)
    })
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
    const failed = persistBindFailure(runtime, updated ?? association, read.objective)
    if (failed !== null) {
      return failed
    }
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
  const ownerId = resolvedOwnerId(runtime, association)
  const acquired = runtime.db.acquireMiotsuObjectiveLease({
    installationId: association.installationId,
    apiOrigin: association.apiOrigin,
    account: association.account,
    objectiveId: association.objectiveId,
    revision: association.revision,
    ownerRunId: ownerId,
    leaseToken: runtime.createKey(),
    nowMs: Date.now(),
    ttlMs: 30 * 60 * 1000
  })
  // Only a process's own durable owner survives a restart; an explicit competitor owner is not adopted.
  if (acquired && !runtime.ownerIdExplicit && association.executionOwnerId !== ownerId) {
    runtime.db.updateMiotsuObjectiveRun(association, { executionOwnerId: ownerId })
  }
  return acquired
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
  resumed: boolean,
  staleRetries = 0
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
      if (staleRetries >= 1) {
        // A version that keeps moving must surface as a retryable failure, never recurse forever.
        return error(
          'objective_state',
          'The objective kept advancing while Kairo tried to start its claim; retry after the next read.',
          'stale_revision'
        )
      }
      const reread = await readMiotsuObjectiveApi(opened.access, association.objectiveId)
      if (!reread.ok) {
        return markFailure(runtime, association, reread.error)
      }
      const retry = reconcileMiotsuObjective(association, reread.objective)
      if (!retry.ok) {
        markStopped(
          runtime,
          association,
          reread.objective,
          reconRejection(retry.reason),
          retry.message
        )
        runtime.db.releaseMiotsuObjectiveLease({
          ...association,
          ownerId: resolvedOwnerId(runtime, association)
        })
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
        retry.phase === 'resume',
        staleRetries + 1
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
  const failed = persistBindFailure(runtime, updated ?? association, started.objective)
  if (failed !== null) {
    return failed
  }
  return { ok: true, association: updated ?? association, objective: started.objective, resumed }
}

/** A start Miotsu accepted must not report success when the local mapping could not be bound. */
function persistBindFailure(
  runtime: MiotsuObjectiveRuntime,
  association: MiotsuObjectiveRunAssociation,
  objective: MiotsuObjectiveRecord
): { ok: false; error: { code: 'objective_state'; message: string; detail: string } } | null {
  const bound = runtime.bindExecution?.(association, objective)
  if (!isBindingFailure(bound)) {
    return null
  }
  const message = `The started objective could not be bound locally: ${bound.message}`
  runtime.db.updateMiotsuObjectiveRun(association, { lastError: message })
  runtime.db.updateMiotsuObjectiveExecutionControl(
    {
      installationId: association.installationId,
      apiOrigin: association.apiOrigin,
      account: association.account,
      objectiveId: association.objectiveId,
      revision: association.revision
    },
    { paused: true, pauseReason: message, outcome: 'blocked', outcomeReason: message }
  )
  return { ok: false, error: { code: 'objective_state', message, detail: bound.code } }
}

function isBindingFailure(bound: unknown): bound is { ok: false; code: string; message: string } {
  return (
    typeof bound === 'object' &&
    bound !== null &&
    'ok' in bound &&
    bound.ok === false &&
    'code' in bound &&
    typeof bound.code === 'string' &&
    'message' in bound &&
    typeof bound.message === 'string'
  )
}
