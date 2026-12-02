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
import { retryAcceptedStatus } from './miotsu-objective-completion-transition'
import { acquireOwnerLease, revokeForCredentialChange } from './miotsu-objective-intake-operations'
import {
  connectionMatches,
  error,
  executionCancelled,
  markFailure,
  markOpenFailure,
  markStopped,
  observeAssociation,
  openMiotsuObjective,
  pinnedAssociation,
  reconRejection,
  resolvedOwnerId,
  selectionOf,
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
  const pinned = pinnedAssociation(runtime, args, args.objective, args.runId)
  if (pinned === null) {
    return error(
      'objective_state',
      'That Run does not own this objective; a work report must name its originating Run.',
      'run_mismatch'
    )
  }
  const opened = await openMiotsuObjective(runtime, selectionOf(pinned), 'status')
  if (!opened.ok) {
    return markOpenFailure(runtime, args, opened.error, pinned)
  }
  const read = await readMiotsuObjectiveApi(opened.access, args.objective)
  if (!read.ok) {
    return markFailure(runtime, pinned, read.error)
  }
  if (!connectionMatches(pinned, opened.connection, opened.access)) {
    return revokeForCredentialChange(runtime, pinned)
  }
  if (executionCancelled(runtime.db, pinned)) {
    return error(
      'objective_state',
      'The objective execution was cancelled locally; no status is written.',
      'execution_cancelled'
    )
  }
  if (!acquireOwnerLease(runtime, pinned)) {
    return error(
      'objective_state',
      'Another execution owner holds this claim; progress is not reported from here.',
      'execution_owner_conflict'
    )
  }
  const reconciled = reconcileMiotsuObjective(pinned, read.objective)
  if (!reconciled.ok) {
    const accepted = await retryAcceptedStatus(runtime, opened, pinned, read, reconciled.reason)
    if (accepted !== null) {
      return accepted
    }
    // A retained key proves a request may have reached Miotsu; let it replay the exact body,
    // but never into a revised or re-graphed objective.
    const replayed =
      read.objective.revision === pinned.revision &&
      read.objective.document.graphVersion === pinned.graphVersion
        ? await replayStoredStatus(runtime, opened, pinned, read)
        : null
    if (replayed !== null) {
      return replayed
    }
    markStopped(
      runtime,
      pinned,
      read.objective,
      reconRejection(reconciled.reason),
      reconciled.message
    )
    runtime.db.releaseMiotsuObjectiveLease({ ...pinned, ownerId: resolvedOwnerId(runtime, pinned) })
    return error('objective_state', reconciled.message, reconciled.reason)
  }
  if (reconciled.phase !== 'active') {
    observeAssociation(runtime, pinned, read.objective)
    runtime.db.releaseMiotsuObjectiveLease({ ...pinned, ownerId: resolvedOwnerId(runtime, pinned) })
    return error(
      'objective_state',
      'The claim is not started; start it before reporting status.',
      'inactive_claim'
    )
  }
  return sendStatus(
    runtime,
    opened,
    pinned,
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
  const hash = statusHash(state, message)
  const key =
    association.lastStatusKey !== null && association.lastStatusHash === hash
      ? association.lastStatusKey
      : runtime.createKey()
  const withKey = runtime.db.updateMiotsuObjectiveRun(association, {
    lastStatusKey: key,
    lastStatusHash: hash,
    lastStatusState: state,
    lastStatusMessage: message ?? null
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
      clearStatusAttempt(runtime, current)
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
    observeAssociation(runtime, association, reread.objective)
    markStopped(
      runtime,
      association,
      reread.objective,
      reconRejection(retry.ok ? 'claim_inactive' : retry.reason),
      retry.ok ? 'The claim is not active.' : retry.message
    )
    runtime.db.releaseMiotsuObjectiveLease({
      ...association,
      ownerId: resolvedOwnerId(runtime, association)
    })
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
      clearStatusAttempt(runtime, association)
    }
    return retryReport
  }
  return finishStatus(runtime, association, retryReport, state)
}

/** Repeats the stored request so Miotsu, not a local enum, decides the terminal outcome. */
async function replayStoredStatus(
  runtime: MiotsuObjectiveRuntime,
  opened: MiotsuObjectiveOpened,
  association: MiotsuObjectiveRunAssociation,
  read: { objective: MiotsuObjectiveRecord; etagVersion: number }
): Promise<MiotsuObjectiveStatusResult | null> {
  if (
    association.lastStatusKey === null ||
    association.lastStatusState === null ||
    association.claimId === null
  ) {
    return null
  }
  const report = await reportMiotsuObjectiveStatusApi(opened.access, {
    objectiveId: association.objectiveId,
    claimId: association.claimId,
    ifMatchVersion: read.etagVersion,
    idempotencyKey: association.lastStatusKey,
    revision: association.revision,
    graphVersion: association.graphVersion,
    executionRef: association.executionRef,
    state: association.lastStatusState,
    ...(association.lastStatusMessage === null ? {} : { message: association.lastStatusMessage })
  })
  return report.ok ? finishStatus(runtime, association, report, association.lastStatusState) : null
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
      lastStatusState: null,
      lastStatusMessage: null,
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

function clearStatusAttempt(
  runtime: MiotsuObjectiveRuntime,
  association: MiotsuObjectiveRunAssociation
): void {
  runtime.db.updateMiotsuObjectiveRun(association, {
    lastStatusKey: null,
    lastStatusHash: null,
    lastStatusState: null,
    lastStatusMessage: null
  })
}

function statusHash(state: MiotsuObjectiveStatusReportState, message: string | undefined): string {
  // The key binds to one exact sanitized body; two same-state reports cannot collide.
  return canonicalJson({ state, message: message ?? null })
}

function isAmbiguousFailure(failure: { code: string }): boolean {
  return (
    failure.code === 'transport' ||
    failure.code === 'server_error' ||
    failure.code === 'rate_limited' ||
    failure.code === 'invalid_response'
  )
}
