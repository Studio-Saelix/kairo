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

export async function completeObjective(
  runtime: MiotsuObjectiveRuntime,
  args: MiotsuObjectiveSelection & {
    objective: string
    runId: string
    receiptIds?: readonly string[]
  }
): Promise<MiotsuObjectiveCompleteResult> {
  const opened = await openMiotsuObjective(runtime, args, 'complete')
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
      'That Run does not own this objective; completion must name its originating Run.',
      'run_mismatch'
    )
  }
  if (!connectionMatches(association, opened.connection, opened.access)) {
    return revokeForCredentialChange(runtime, association)
  }
  if (executionCancelled(runtime.db, association)) {
    return error(
      'objective_state',
      'The objective execution was cancelled locally; completion is not written.',
      'execution_cancelled'
    )
  }
  const reconciled = reconcileMiotsuObjective(association, read.objective)
  if (!reconciled.ok) {
    const retry =
      read.objective.status === 'completed'
        ? exactCompletionRetry(runtime, association, args.receiptIds)
        : null
    if (retry !== null) {
      return { ok: true, association, objective: read.objective, receiptIds: retry }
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
    return error('objective_state', 'Only a started claim can complete.', 'inactive_claim')
  }
  const selected = selectCompletionReceipts(runtime, association, read.objective, args.receiptIds)
  if (!selected.ok) {
    return error('objective_state', selected.message, selected.code)
  }
  const key = completionKey(association, selected.receiptIds)
  const completed = await completeMiotsuObjectiveApi(opened.access, {
    objectiveId: association.objectiveId,
    claimId: reconciled.claim.claimId,
    ifMatchVersion: read.etagVersion,
    idempotencyKey: key,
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
    claimVersion: claim?.version ?? association.claimVersion,
    lastCompletionKey: key,
    lastCompletionReceipts: JSON.stringify(selected.receiptIds),
    connectionState: 'retired',
    lastSuccessfulSyncAt: new Date().toISOString(),
    lastError: null
  })
  runtime.db.releaseMiotsuObjectiveLease({ ...association, ownerId: runtime.ownerId })
  return {
    ok: true,
    association: updated ?? association,
    objective: completed.objective,
    receiptIds: selected.receiptIds
  }
}

function exactCompletionRetry(
  runtime: MiotsuObjectiveRuntime,
  association: MiotsuObjectiveRunAssociation,
  requested: readonly string[] | undefined
): string[] | null {
  if (association.lastCompletionReceipts === null) {
    return null
  }
  const known = runtime.db.listMiotsuObjectiveReceipts(association)
  if (
    requested !== undefined &&
    requested.some((id) => !known.some((row) => row.receipt_id === id))
  ) {
    return null
  }
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Kairo stored this JSON from its own completion request.
    const stored = JSON.parse(association.lastCompletionReceipts) as string[]
    return requested === undefined || sameSet(stored, requested) ? stored : null
  } catch {
    return null
  }
}

function selectCompletionReceipts(
  runtime: MiotsuObjectiveRuntime,
  association: MiotsuObjectiveRunAssociation,
  objective: MiotsuObjectiveRecord,
  requested: readonly string[] | undefined
): { ok: true; receiptIds: string[] } | { ok: false; code: string; message: string } {
  const receipts = runtime.db.listMiotsuObjectiveReceipts(association)
  const accepted = requested === undefined ? null : new Set(requested)
  const ids: string[] = []
  for (const required of objective.requiredWork) {
    const allForIssue = receipts.filter(
      (row) => row.issue_id === required.issueId && row.issue_kind === required.issueKind
    )
    // A failed required receipt blocks completion even when the caller omitted it. REQ-244.
    if (allForIssue.some((row) => row.outcome === 'failed')) {
      return {
        ok: false,
        code: 'evidence_required',
        message: `Issue ${required.issueId} has an accepted failed receipt; report failed instead.`
      }
    }
    const completed = allForIssue.find(
      (row) => row.outcome === 'completed' && (accepted === null || accepted.has(row.receipt_id))
    )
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

function sameSet(left: readonly string[], right: readonly string[]): boolean {
  const a = [...new Set(left)].sort()
  const b = [...new Set(right)].sort()
  return a.length === b.length && a.every((value, index) => value === b[index])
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
