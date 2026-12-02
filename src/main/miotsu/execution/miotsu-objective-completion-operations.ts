import { createHash } from 'node:crypto'
import type {
  MiotsuObjectiveCompleteResult,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation,
  MiotsuObjectiveSelection
} from '../../../shared/miotsu/miotsu-objective-types'
import { readMiotsuObjectiveApi } from './miotsu-objective-api'
import { completeMiotsuObjectiveApi } from './miotsu-objective-write-api'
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

export async function completeObjective(
  runtime: MiotsuObjectiveRuntime,
  args: MiotsuObjectiveSelection & { objective: string; receiptIds?: readonly string[] }
): Promise<MiotsuObjectiveCompleteResult> {
  const opened = await openMiotsuObjective(runtime, args, 'complete')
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
    return error('objective_state', 'Only a started claim can complete.', 'inactive_claim')
  }
  const selected = selectCompletionReceipts(runtime, association, read.objective, args.receiptIds)
  if (!selected.ok) {
    return error('objective_state', selected.message, selected.code)
  }
  const completed = await completeMiotsuObjectiveApi(opened.access, {
    objectiveId: association.objectiveId,
    claimId: reconciled.claim.claimId,
    ifMatchVersion: read.etagVersion,
    idempotencyKey: completionKey(association, selected.receiptIds),
    revision: association.revision,
    graphVersion: association.graphVersion,
    executionRef: association.executionRef,
    receiptIds: selected.receiptIds
  })
  if (!completed.ok) {
    markFailure(runtime, association, completed.error)
    return completed
  }
  const claim = completed.objective.claims.find((entry) => entry.claimId === association.claimId)
  const updated = runtime.db.updateMiotsuObjectiveRun(association, {
    objectiveVersion: completed.etagVersion ?? completed.objective.version,
    objectiveStatus: completed.objective.status,
    claimState: claim?.state ?? 'completed',
    connectionState: 'retired',
    lastSuccessfulSyncAt: new Date().toISOString(),
    lastError: null
  })
  return {
    ok: true,
    association: updated ?? association,
    objective: completed.objective,
    receiptIds: selected.receiptIds
  }
}

function selectCompletionReceipts(
  runtime: MiotsuObjectiveRuntime,
  association: MiotsuObjectiveRunAssociation,
  objective: MiotsuObjectiveRecord,
  requested: readonly string[] | undefined
): { ok: true; receiptIds: string[] } | { ok: false; code: string; message: string } {
  const receipts = runtime.db.listMiotsuObjectiveReceipts(association)
  const accepted = new Set(requested ?? [])
  const ids: string[] = []
  for (const required of objective.requiredWork) {
    const candidates = receipts.filter(
      (row) =>
        row.issue_id === required.issueId &&
        row.issue_kind === required.issueKind &&
        (requested === undefined || accepted.has(row.receipt_id))
    )
    if (candidates.some((row) => row.outcome === 'failed')) {
      return {
        ok: false,
        code: 'evidence_required',
        message: `Issue ${required.issueId} has an accepted failed receipt; report failed instead.`
      }
    }
    const completed = candidates.find((row) => row.outcome === 'completed')
    if (completed === undefined) {
      return {
        ok: false,
        code: 'evidence_required',
        message: `Issue ${required.issueId} has no completed receipt for this claim and revision.`
      }
    }
    ids.push(completed.receipt_id)
  }
  if (requested !== undefined && requested.some((id) => !ids.includes(id))) {
    return {
      ok: false,
      code: 'evidence_required',
      message: 'Completion names a receipt that does not cover a required work entry.'
    }
  }
  return { ok: true, receiptIds: [...new Set(ids)].sort() }
}

function completionKey(
  association: MiotsuObjectiveRunAssociation,
  receiptIds: readonly string[]
): string {
  const digest = createHash('sha256')
    .update(`${association.runId}:${receiptIds.join(',')}`)
    .digest('hex')
  return `kairo-complete-${digest.slice(0, 40)}`
}
