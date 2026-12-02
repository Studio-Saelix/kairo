import type {
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation,
  MiotsuObjectiveSelection,
  MiotsuObjectiveStatusReportState,
  MiotsuObjectiveStatusResult
} from '../../../shared/miotsu/miotsu-objective-types'
import { redactMiotsuSecretText } from '../../../shared/miotsu/miotsu-secret-redaction'
import { canonicalJson } from './miotsu-objective-receipt'
import { readMiotsuObjectiveApi } from './miotsu-objective-api'
import { reportMiotsuObjectiveStatusApi } from './miotsu-objective-write-api'
import { reconcileMiotsuObjective } from './miotsu-objective-reconcile'
import { acquireOwnerLease, revokeForCredentialChange } from './miotsu-objective-intake-operations'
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
  type MiotsuObjectiveOpened,
  type MiotsuObjectiveRuntime
} from './miotsu-objective-service-context'

export async function reportObjectiveStatus(
  runtime: MiotsuObjectiveRuntime,
  args: MiotsuObjectiveSelection & {
    objective: string
    runId: string
    state: MiotsuObjectiveStatusReportState
    message?: string
  }
): Promise<MiotsuObjectiveStatusResult> {
  const opened = await openMiotsuObjective(runtime, args, 'status')
  if (!opened.ok) {
    return markOpenFailure(runtime, args, opened.error)
  }
  const read = await readMiotsuObjectiveApi(opened.access, args.objective)
  if (!read.ok) {
    return markFailureByIdentity(runtime, opened.connection, args.objective, read.error)
  }
  const association = associationForRun(runtime, opened.connection, args.objective, args.runId)
  if (association === null) {
    return error(
      'objective_state',
      'That Run does not own this objective; a work report must name its originating Run.',
      'run_mismatch'
    )
  }
  if (!connectionMatches(association, opened.connection, opened.access)) {
    return revokeForCredentialChange(runtime, association)
  }
  if (executionCancelled(runtime.db, association)) {
    return error(
      'objective_state',
      'The objective execution was cancelled locally; no status is written.',
      'execution_cancelled'
    )
  }
  if (!acquireOwnerLease(runtime, association)) {
    return error(
      'objective_state',
      'Another execution owner holds this claim; progress is not reported from here.',
      'execution_owner_conflict'
    )
  }
  const reconciled = reconcileMiotsuObjective(association, read.objective)
  if (!reconciled.ok) {
    const terminal =
      read.objective.status === 'completed' ||
      read.objective.status === 'failed' ||
      read.objective.status === 'cancelled'
    if (
      terminal &&
      association.lastReportedState === args.state &&
      association.lastStatusKey === null &&
      association.claimState !== null
    ) {
      // An exact known retry retrieves the historical result without moving authority.
      return { ok: true, association, objective: read.objective, replayed: true }
    }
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
  if (reconciled.phase !== 'active') {
    runtime.db.releaseMiotsuObjectiveLease({ ...association, ownerId: runtime.ownerId })
    return error(
      'objective_state',
      'The claim is not started; start it before reporting status.',
      'inactive_claim'
    )
  }
  return sendStatus(
    runtime,
    opened,
    association,
    read.etagVersion,
    args.state,
    args.message === undefined ? undefined : redactMiotsuSecretText(args.message),
    reconciled.claim.claimId
  )
}

async function sendStatus(
  runtime: MiotsuObjectiveRuntime,
  opened: MiotsuObjectiveOpened,
  association: MiotsuObjectiveRunAssociation,
  etagVersion: number,
  state: MiotsuObjectiveStatusReportState,
  message: string | undefined,
  claimId: string
): Promise<MiotsuObjectiveStatusResult> {
  const hash = statusHash(state)
  // A key belongs to one logical heartbeat; a successful report clears it so the next heartbeat
  // gets a new durable key. Only an ambiguous retry of this heartbeat reuses it. REQ-219.
  const key =
    association.lastStatusKey !== null && association.lastStatusHash === hash
      ? association.lastStatusKey
      : runtime.createKey()
  const withKey = runtime.db.updateMiotsuObjectiveRun(association, {
    lastStatusKey: key,
    lastStatusHash: hash
  })
  const current = withKey ?? association
  const report = await reportMiotsuObjectiveStatusApi(opened.access, {
    objectiveId: association.objectiveId,
    claimId,
    ifMatchVersion: etagVersion,
    idempotencyKey: key,
    revision: association.revision,
    graphVersion: association.graphVersion,
    executionRef: association.executionRef,
    state,
    ...(message === undefined ? {} : { message })
  })
  if (!report.ok) {
    if (report.error.rejectionCode === 'stale_revision') {
      return retryAfterStale(runtime, opened, current, claimId, state, message, key)
    }
    markFailure(runtime, current, report.error)
    if (!isAmbiguousFailure(report.error)) {
      runtime.db.updateMiotsuObjectiveRun(current, { lastStatusKey: null, lastStatusHash: null })
    }
    return report
  }
  return finishStatus(runtime, current, report, state)
}

async function retryAfterStale(
  runtime: MiotsuObjectiveRuntime,
  opened: MiotsuObjectiveOpened,
  association: MiotsuObjectiveRunAssociation,
  claimId: string,
  state: MiotsuObjectiveStatusReportState,
  message: string | undefined,
  key: string
): Promise<MiotsuObjectiveStatusResult> {
  const reread = await readMiotsuObjectiveApi(opened.access, association.objectiveId)
  if (!reread.ok) {
    return markFailure(runtime, association, reread.error)
  }
  const retry = reconcileMiotsuObjective(association, reread.objective)
  if (!retry.ok || retry.phase !== 'active') {
    markStopped(
      runtime,
      association,
      reread.objective,
      reconRejection(retry.ok ? 'claim_inactive' : retry.reason),
      retry.ok ? 'The claim is not active.' : retry.message
    )
    runtime.db.releaseMiotsuObjectiveLease({ ...association, ownerId: runtime.ownerId })
    return error('objective_state', 'The objective changed before status was accepted.')
  }
  const retryReport = await reportMiotsuObjectiveStatusApi(opened.access, {
    objectiveId: association.objectiveId,
    claimId,
    ifMatchVersion: reread.etagVersion,
    idempotencyKey: key,
    revision: association.revision,
    graphVersion: association.graphVersion,
    executionRef: association.executionRef,
    state,
    ...(message === undefined ? {} : { message })
  })
  if (!retryReport.ok) {
    markFailure(runtime, association, retryReport.error)
    if (!isAmbiguousFailure(retryReport.error)) {
      runtime.db.updateMiotsuObjectiveRun(association, {
        lastStatusKey: null,
        lastStatusHash: null
      })
    }
    return retryReport
  }
  return finishStatus(runtime, association, retryReport, state)
}

function finishStatus(
  runtime: MiotsuObjectiveRuntime,
  association: MiotsuObjectiveRunAssociation,
  report: { objective: MiotsuObjectiveRecord; etagVersion: number | null; replayed: boolean },
  state: MiotsuObjectiveStatusReportState
): MiotsuObjectiveStatusResult {
  const claim = report.objective.claims.find((entry) => entry.claimId === association.claimId)
  const updated = runtime.db.updateMiotsuObjectiveRunIfClaim(
    association,
    { claimId: association.claimId, claimVersion: association.claimVersion },
    {
      objectiveVersion: report.etagVersion ?? report.objective.version,
      objectiveStatus: report.objective.status,
      claimState: claim?.state ?? association.claimState,
      claimVersion: claim?.version ?? association.claimVersion,
      lastReportedState: state,
      lastStatusKey: null,
      lastStatusHash: null,
      connectionState: 'connected',
      lastSuccessfulSyncAt: new Date().toISOString(),
      lastError: null
    }
  )
  return {
    ok: true,
    association: updated ?? association,
    objective: report.objective,
    replayed: report.replayed
  }
}

function statusHash(state: MiotsuObjectiveStatusReportState): string {
  // The message is untrusted text; never store its digest. Only the state identifies a heartbeat.
  return canonicalJson({ state })
}

function isAmbiguousFailure(failure: { code: string }): boolean {
  return (
    failure.code === 'transport' ||
    failure.code === 'server_error' ||
    failure.code === 'rate_limited' ||
    failure.code === 'invalid_response'
  )
}
