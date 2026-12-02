import type {
  MiotsuObjectiveEvidenceReceipt,
  MiotsuObjectiveEvidenceResult,
  MiotsuObjectiveRunAssociation,
  MiotsuObjectiveRunResult,
  MiotsuObjectiveSelection
} from '../../../shared/miotsu/miotsu-objective-types'
import { readMiotsuObjectiveApi } from './miotsu-objective-api'
import { buildMiotsuObjectiveReceipt } from './miotsu-objective-receipt'
import { reportMiotsuObjectiveEvidenceApi } from './miotsu-objective-write-api'
import { reconcileMiotsuObjective } from './miotsu-objective-reconcile'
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

export async function reportObjectiveEvidence(
  runtime: MiotsuObjectiveRuntime,
  args: MiotsuObjectiveSelection & { objective: string; result: MiotsuObjectiveRunResult }
): Promise<MiotsuObjectiveEvidenceResult> {
  const opened = await openMiotsuObjective(runtime, args, 'evidence')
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
    return error('objective_state', 'Only a started claim can append evidence.', 'inactive_claim')
  }
  const built = buildMiotsuObjectiveReceipt(read.objective, reconciled.claim, args.result)
  if (!built.ok) {
    return error('objective_refused', built.message, built.code)
  }
  const submitted = await reportMiotsuObjectiveEvidenceApi(opened.access, {
    objectiveId: association.objectiveId,
    claimId: reconciled.claim.claimId,
    ifMatchVersion: read.etagVersion,
    receipt: built.receipt
  })
  if (!submitted.ok) {
    if (submitted.error.rejectionCode === 'stale_revision') {
      return retryEvidence(runtime, opened, association, built.receipt)
    }
    markFailure(runtime, association, submitted.error)
    return submitted
  }
  return finishEvidence(runtime, association, built.receipt, submitted)
}

async function retryEvidence(
  runtime: MiotsuObjectiveRuntime,
  opened: { access: Parameters<typeof readMiotsuObjectiveApi>[0] },
  association: MiotsuObjectiveRunAssociation,
  receipt: MiotsuObjectiveEvidenceReceipt
): Promise<MiotsuObjectiveEvidenceResult> {
  const reread = await readMiotsuObjectiveApi(opened.access, association.objectiveId)
  if (!reread.ok) {
    return markFailure(runtime, association, reread.error)
  }
  const retry = reconcileMiotsuObjective(association, reread.objective)
  if (!retry.ok || retry.phase !== 'active') {
    return error('objective_state', 'The objective changed before evidence was accepted.')
  }
  const retrySubmit = await reportMiotsuObjectiveEvidenceApi(opened.access, {
    objectiveId: association.objectiveId,
    claimId: retry.claim.claimId,
    ifMatchVersion: reread.etagVersion,
    receipt
  })
  if (!retrySubmit.ok) {
    markFailure(runtime, association, retrySubmit.error)
    return retrySubmit
  }
  return finishEvidence(runtime, association, receipt, retrySubmit)
}

function finishEvidence(
  runtime: MiotsuObjectiveRuntime,
  association: MiotsuObjectiveRunAssociation,
  receipt: MiotsuObjectiveEvidenceReceipt,
  submitted: { etagVersion: number | null; replayed: boolean }
): MiotsuObjectiveEvidenceResult {
  runtime.db.upsertMiotsuObjectiveReceipt({
    installationId: association.installationId,
    objectiveId: association.objectiveId,
    revision: association.revision,
    receiptId: receipt.receiptId,
    issueId: receipt.issueRef.issueId,
    issueKind: receipt.issueKind,
    outcome: receipt.outcome
  })
  const updated = runtime.db.updateMiotsuObjectiveRun(association, {
    objectiveVersion: submitted.etagVersion ?? association.objectiveVersion,
    connectionState: 'connected',
    lastSuccessfulSyncAt: new Date().toISOString(),
    lastError: null
  })
  return {
    ok: true,
    association: updated ?? association,
    receipt,
    replayed: submitted.replayed
  }
}
