import type {
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation,
  MiotsuObjectiveSelection,
  MiotsuObjectiveStatusReportState,
  MiotsuObjectiveStatusResult
} from '../../../shared/miotsu/miotsu-objective-types'
import { canonicalJson } from './miotsu-objective-receipt'
import { readMiotsuObjectiveApi } from './miotsu-objective-api'
import { reportMiotsuObjectiveStatusApi } from './miotsu-objective-write-api'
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

export async function reportObjectiveStatus(
  runtime: MiotsuObjectiveRuntime,
  args: MiotsuObjectiveSelection & {
    objective: string
    state: MiotsuObjectiveStatusReportState
    message?: string
  }
): Promise<MiotsuObjectiveStatusResult> {
  const opened = await openMiotsuObjective(runtime, args, 'status')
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
  if (reconciled.phase !== 'active') {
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
    args.message,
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
  const hash = canonicalJson({ state, message: message ?? null })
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
  const updated = runtime.db.updateMiotsuObjectiveRun(association, {
    objectiveVersion: report.etagVersion ?? report.objective.version,
    objectiveStatus: report.objective.status,
    claimState: claim?.state ?? association.claimState,
    lastReportedState: state,
    connectionState: 'connected',
    lastSuccessfulSyncAt: new Date().toISOString(),
    lastError: null
  })
  return {
    ok: true,
    association: updated ?? association,
    objective: report.objective,
    replayed: report.replayed
  }
}
