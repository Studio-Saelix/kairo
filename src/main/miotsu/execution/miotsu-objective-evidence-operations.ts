import type {
  MiotsuObjectiveEvidenceReceipt,
  MiotsuObjectiveEvidenceResult,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation,
  MiotsuObjectiveRunResult,
  MiotsuObjectiveSelection
} from '../../../shared/miotsu/miotsu-objective-types'
import { readMiotsuObjectiveApi } from './miotsu-objective-api'
import { buildMiotsuObjectiveReceipt, canonicalJson } from './miotsu-objective-receipt'
import { deriveObjectiveRunResult } from './miotsu-objective-evidence'
import { objectiveBindingKey } from './miotsu-objective-execution-binding'
import { reportMiotsuObjectiveEvidenceApi } from './miotsu-objective-write-api'
import { reconcileMiotsuObjective } from './miotsu-objective-reconcile'
import { revokeForCredentialChange } from './miotsu-objective-intake-operations'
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
  selectionOf,
  type MiotsuObjectiveOpened,
  type MiotsuObjectiveRuntime
} from './miotsu-objective-service-context'

export async function reportObjectiveEvidence(
  runtime: MiotsuObjectiveRuntime,
  args: MiotsuObjectiveSelection & {
    objective: string
    runId: string
    issueId: number
    taskId?: string
  }
): Promise<MiotsuObjectiveEvidenceResult> {
  const pinned = pinnedAssociation(runtime, args, args.objective, args.runId)
  if (pinned === null) {
    return error(
      'objective_state',
      'That Run does not own this objective; evidence must name its originating Run.',
      'run_mismatch'
    )
  }
  const opened = await openMiotsuObjective(runtime, selectionOf(pinned), 'evidence')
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
      'The objective execution was cancelled locally; no evidence is written.',
      'execution_cancelled'
    )
  }
  const reconciled = reconcileMiotsuObjective(pinned, read.objective)
  if (!reconciled.ok) {
    const replayed =
      read.objective.revision === pinned.revision &&
      read.objective.document.graphVersion === pinned.graphVersion
        ? await replayStoredReceipt(runtime, opened, pinned, read, args)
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
    return error('objective_state', reconciled.message, reconciled.reason)
  }
  if (reconciled.phase !== 'active') {
    observeAssociation(runtime, pinned, read.objective)
    return error('objective_state', 'Only a started claim can append evidence.', 'inactive_claim')
  }
  const recorded = readObservedEvidence(
    runtime,
    pinned,
    read.objective,
    args.issueId,
    args.taskId,
    reconciled.claim.branch
  )
  if (recorded === null) {
    return error(
      'objective_refused',
      'Kairo has no independently observed evidence for this issue in the pinned Run; it will not invent a receipt.',
      'evidence_missing'
    )
  }
  const built = buildMiotsuObjectiveReceipt(read.objective, reconciled.claim, recorded)
  if (!built.ok) {
    return error('objective_refused', built.message, built.code)
  }
  const total = changedFilesAcrossObjective(runtime, pinned, recorded)
  if (total > read.objective.policy.maxFilesChanged) {
    return error(
      'objective_refused',
      `The objective would change ${total} files; it allows ${read.objective.policy.maxFilesChanged}.`,
      'files_limit'
    )
  }
  // Persist the exact request and key before the first send; Miotsu replays it on a retry.
  runtime.db.upsertMiotsuObjectiveReceipt({
    ...pinned,
    receiptId: built.receipt.receiptId,
    issueId: built.receipt.issueRef.issueId,
    issueKind: built.receipt.issueKind,
    outcome: built.receipt.outcome,
    payload: canonicalJson(built.receipt)
  })
  const submitted = await reportMiotsuObjectiveEvidenceApi(opened.access, {
    objectiveId: pinned.objectiveId,
    claimId: reconciled.claim.claimId,
    ifMatchVersion: read.etagVersion,
    receipt: built.receipt
  })
  if (!submitted.ok) {
    if (submitted.error.rejectionCode === 'stale_revision') {
      return retryEvidence(runtime, opened, pinned, built.receipt)
    }
    markFailure(runtime, pinned, submitted.error)
    return submitted
  }
  return finishEvidence(runtime, pinned, built.receipt, submitted)
}

async function retryEvidence(
  runtime: MiotsuObjectiveRuntime,
  opened: MiotsuObjectiveOpened,
  association: MiotsuObjectiveRunAssociation,
  receipt: MiotsuObjectiveEvidenceReceipt
): Promise<MiotsuObjectiveEvidenceResult> {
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
  submitted: { etagVersion: number | null; replayed: boolean },
  healthy = true
): MiotsuObjectiveEvidenceResult {
  runtime.db.upsertMiotsuObjectiveReceipt({
    ...association,
    receiptId: receipt.receiptId,
    issueId: receipt.issueRef.issueId,
    issueKind: receipt.issueKind,
    outcome: receipt.outcome,
    payload: canonicalJson(receipt)
  })
  const updated = runtime.db.updateMiotsuObjectiveRun(
    association,
    healthy
      ? {
          objectiveVersion: submitted.etagVersion ?? association.objectiveVersion,
          connectionState: 'connected',
          lastSuccessfulSyncAt: new Date().toISOString(),
          lastError: null
        }
      : { objectiveVersion: submitted.etagVersion ?? association.objectiveVersion }
  )
  return {
    ok: true,
    association: updated ?? association,
    receipt,
    replayed: submitted.replayed
  }
}

/** Sends the already-persisted exact receipt so Miotsu replays it instead of trusting the cache. */
async function replayStoredReceipt(
  runtime: MiotsuObjectiveRuntime,
  opened: MiotsuObjectiveOpened,
  association: MiotsuObjectiveRunAssociation,
  read: { objective: MiotsuObjectiveRecord; etagVersion: number },
  args: { issueId: number; taskId?: string }
): Promise<MiotsuObjectiveEvidenceResult | null> {
  const receipt = historicalReceipt(runtime, association, args.issueId, args.taskId)
  if (receipt === null || association.claimId === null) {
    return null
  }
  const submitted = await reportMiotsuObjectiveEvidenceApi(opened.access, {
    objectiveId: association.objectiveId,
    claimId: association.claimId,
    ifMatchVersion: read.etagVersion,
    receipt
  })
  return submitted.ok ? finishEvidence(runtime, association, receipt, submitted, false) : null
}

function changedFilesAcrossObjective(
  runtime: MiotsuObjectiveRuntime,
  association: MiotsuObjectiveRunAssociation,
  next: MiotsuObjectiveRunResult
): number {
  let total = next.changedFiles?.length ?? 0
  for (const row of runtime.db.listMiotsuObjectiveIssueEvidence(objectiveBindingKey(association))) {
    if (row.issueId === next.issueId || row.evidence === null) {
      continue
    }
    total += row.evidence.implementation?.changedFiles.length ?? 0
  }
  return total
}

function parseReceipt(payload: string): MiotsuObjectiveEvidenceReceipt | null {
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Kairo wrote this payload from a receipt it built.
    return JSON.parse(payload) as MiotsuObjectiveEvidenceReceipt
  } catch {
    return null
  }
}

function historicalReceipt(
  runtime: MiotsuObjectiveRuntime,
  association: MiotsuObjectiveRunAssociation,
  issueId: number,
  taskId: string | undefined
): MiotsuObjectiveEvidenceReceipt | null {
  const binding = runtime.db.getMiotsuObjectiveIssueBinding(
    objectiveBindingKey(association),
    issueId
  )
  if (binding === null || (taskId !== undefined && binding.taskId !== taskId)) {
    return null
  }
  const receipts = runtime.db.listMiotsuObjectiveReceipts(association)
  for (const row of receipts) {
    if (row.issue_id !== issueId || row.payload === null) {
      continue
    }
    const receipt = parseReceipt(row.payload)
    if (
      receipt !== null &&
      receipt.objectiveId === association.objectiveId &&
      receipt.claimId === association.claimId &&
      receipt.executionRef === association.executionRef &&
      receipt.revision === association.revision &&
      receipt.issueRef.issueId === issueId
    ) {
      return receipt
    }
  }
  return null
}

/**
 * Evidence comes only from what Kairo observed and persisted for this issue. A worker's task
 * result is never read here; the receipt builder still validates the observed facts.
 */
function readObservedEvidence(
  runtime: MiotsuObjectiveRuntime,
  association: MiotsuObjectiveRunAssociation,
  objective: MiotsuObjectiveRecord,
  issueId: number,
  taskId: string | undefined,
  branch: string
): MiotsuObjectiveRunResult | null {
  const key = objectiveBindingKey(association)
  const binding = runtime.db.getMiotsuObjectiveIssueBinding(key, issueId)
  if (binding === null || (taskId !== undefined && binding.taskId !== taskId)) {
    return null
  }
  const row = runtime.db.getMiotsuObjectiveIssueEvidence(key, issueId)
  if (row?.evidence === null || row?.evidence === undefined || row.taskId !== binding.taskId) {
    return null
  }
  const derived = deriveObjectiveRunResult(objective, binding, row.evidence, branch)
  return derived.ok ? derived.result : null
}
