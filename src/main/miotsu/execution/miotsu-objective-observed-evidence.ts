import type {
  MiotsuObjectiveEvidenceReceipt,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation,
  MiotsuObjectiveRunResult
} from '../../../shared/miotsu/miotsu-objective-types'
import { deriveObjectiveRunResult } from './miotsu-objective-evidence'
import { objectiveBindingKey } from './miotsu-objective-execution-binding'
import type { MiotsuObjectiveRuntime } from './miotsu-objective-service-context'

export function changedFilesAcrossObjective(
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

export function historicalReceipt(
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
export function readObservedEvidence(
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
  if (
    row?.evidence == null ||
    row.taskId !== binding.taskId ||
    row.attempt !== binding.attempts ||
    row.state === 'rejected'
  ) {
    return null
  }
  const derived = deriveObjectiveRunResult(objective, binding, row.evidence, branch)
  return derived.ok ? derived.result : null
}
