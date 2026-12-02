import type {
  MiotsuObjectiveEvidenceReceipt,
  MiotsuObjectiveEvidenceResult,
  MiotsuObjectiveRunAssociation,
  MiotsuObjectiveRunResult,
  MiotsuObjectiveSelection
} from '../../../shared/miotsu/miotsu-objective-types'
import { readMiotsuObjectiveApi } from './miotsu-objective-api'
import { buildMiotsuObjectiveReceipt, canonicalJson } from './miotsu-objective-receipt'
import { parseMiotsuObjectiveRunResult } from './miotsu-objective-result-model'
import { reportMiotsuObjectiveEvidenceApi } from './miotsu-objective-write-api'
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
  type MiotsuObjectiveOpened,
  type MiotsuObjectiveRuntime
} from './miotsu-objective-service-context'

type RecordedTaskEvidence = Readonly<{ taskId: string; result: MiotsuObjectiveRunResult }>

export async function reportObjectiveEvidence(
  runtime: MiotsuObjectiveRuntime,
  args: MiotsuObjectiveSelection & {
    objective: string
    runId: string
    issueId: number
    taskId?: string
  }
): Promise<MiotsuObjectiveEvidenceResult> {
  const opened = await openMiotsuObjective(runtime, args, 'evidence')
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
      'That Run does not own this objective; evidence must name its originating Run.',
      'run_mismatch'
    )
  }
  if (!connectionMatches(association, opened.connection, opened.access)) {
    return revokeForCredentialChange(runtime, association)
  }
  if (executionCancelled(runtime.db, association)) {
    return error(
      'objective_state',
      'The objective execution was cancelled locally; no evidence is written.',
      'execution_cancelled'
    )
  }
  const reconciled = reconcileMiotsuObjective(association, read.objective)
  if (!reconciled.ok) {
    const terminal =
      read.objective.status === 'completed' ||
      read.objective.status === 'failed' ||
      read.objective.status === 'cancelled'
    const historical = terminal ? historicalReceipt(runtime, association, args.issueId) : null
    if (historical !== null) {
      return {
        ok: true,
        association,
        receipt: historical,
        replayed: true
      }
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
    return error('objective_state', 'Only a started claim can append evidence.', 'inactive_claim')
  }
  const recorded = findRecordedTaskEvidence(runtime, association, args.issueId, args.taskId)
  if (recorded === null) {
    return error(
      'objective_refused',
      'Kairo has no completed task evidence for this issue in the pinned Run; it will not invent a receipt.',
      'evidence_missing'
    )
  }
  const built = buildMiotsuObjectiveReceipt(read.objective, reconciled.claim, recorded.result)
  if (!built.ok) {
    return error('objective_refused', built.message, built.code)
  }
  const existing = runtime.db.getMiotsuObjectiveReceipt(
    association.installationId,
    association.objectiveId,
    association.revision,
    built.receipt.receiptId
  )
  if (existing !== null) {
    return {
      ok: true,
      association,
      receipt: built.receipt,
      replayed: true
    }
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
    outcome: receipt.outcome,
    payload: canonicalJson(receipt)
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

function historicalReceipt(
  runtime: MiotsuObjectiveRuntime,
  association: MiotsuObjectiveRunAssociation,
  issueId: number
): MiotsuObjectiveEvidenceReceipt | null {
  const receipts = runtime.db.listMiotsuObjectiveReceipts(association)
  for (const row of receipts) {
    if (row.issue_id !== issueId || row.payload === null) {
      continue
    }
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Kairo wrote this payload from a receipt it built.
      const receipt = JSON.parse(row.payload) as MiotsuObjectiveEvidenceReceipt
      if (
        receipt.claimId === association.claimId &&
        receipt.executionRef === association.executionRef
      ) {
        return receipt
      }
    } catch {
      // A corrupt local payload is not evidence; keep looking.
    }
  }
  return null
}

/**
 * Evidence comes only from a completed orchestration task Kairo recorded in the pinned Run. The
 * task result is untrusted data; the receipt builder still verifies it against the objective.
 */
function findRecordedTaskEvidence(
  runtime: MiotsuObjectiveRuntime,
  association: MiotsuObjectiveRunAssociation,
  issueId: number,
  taskId: string | undefined
): RecordedTaskEvidence | null {
  const params: (string | number)[] = [association.runId]
  let sql = `SELECT id, result FROM tasks WHERE run_id = ? AND status = 'completed' AND result IS NOT NULL`
  if (taskId !== undefined) {
    sql += ` AND id = ?`
    params.push(taskId)
  }
  sql += ` ORDER BY completed_at DESC, rowid DESC`
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SQLite returns the task rows selected by the fixed query.
  const rows = runtime.db.db.prepare(sql).all(...params) as {
    id: string
    result: string | null
  }[]
  for (const row of rows) {
    if (row.result === null) {
      continue
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(row.result)
    } catch {
      continue
    }
    const result = parseMiotsuObjectiveRunResult(parsed)
    if (result !== null && result.issueId === issueId) {
      return { taskId: row.id, result }
    }
  }
  return null
}
