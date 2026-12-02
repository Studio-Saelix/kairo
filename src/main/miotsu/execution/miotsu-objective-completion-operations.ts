import { createHash } from 'node:crypto'
import type {
  MiotsuObjectiveCompleteResult,
  MiotsuObjectiveEvidenceReceipt,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation,
  MiotsuObjectiveSelection
} from '../../../shared/miotsu/miotsu-objective-types'
import { readMiotsuObjectiveApi } from './miotsu-objective-api'
import { completeMiotsuObjectiveApi } from './miotsu-objective-write-api'
import { reconcileMiotsuObjective } from './miotsu-objective-reconcile'
import { revokeForCredentialChange } from './miotsu-objective-intake-operations'
import { readObjectiveCompletionAuthority } from './miotsu-objective-completion-authority'
import {
  finishObjectiveCompletion,
  retryAcceptedObjectiveCompletion
} from './miotsu-objective-completion-transition'
import {
  connectionMatches,
  error,
  executionCancelled,
  markFailure,
  markOpenFailure,
  markStopped,
  openMiotsuObjective,
  pinnedAssociation,
  reconRejection,
  selectionOf,
  type MiotsuObjectiveOpened,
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
  const pinned = pinnedAssociation(runtime, args, args.objective, args.runId)
  if (pinned === null) {
    return error(
      'objective_state',
      'That Run does not own this objective; completion must name its originating Run.',
      'run_mismatch'
    )
  }
  const opened = await openMiotsuObjective(runtime, selectionOf(pinned), 'complete')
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
      'The objective execution was cancelled locally; completion is not written.',
      'execution_cancelled'
    )
  }
  const authority = readObjectiveCompletionAuthority(runtime.db, pinned, read.objective)
  if (authority !== null) {
    return error('objective_state', authority.message, authority.code)
  }
  const reconciled = reconcileMiotsuObjective(pinned, read.objective)
  if (!reconciled.ok) {
    if (
      reconciled.reason === 'completed' &&
      read.objective.revision === pinned.revision &&
      read.objective.document.graphVersion === pinned.graphVersion
    ) {
      const retried = await retryAcceptedObjectiveCompletion({
        runtime,
        opened,
        association: pinned,
        objective: read.objective,
        etagVersion: read.etagVersion
      })
      if (retried !== null) {
        return retried
      }
    }
    const replayed =
      read.objective.revision === pinned.revision &&
      read.objective.document.graphVersion === pinned.graphVersion
        ? await replayCompletion(runtime, opened, pinned, read, args.receiptIds)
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
    return error('objective_state', 'Only a started claim can complete.', 'inactive_claim')
  }
  const selected = selectCompletionReceipts(runtime, pinned, read.objective, args.receiptIds)
  if (!selected.ok) {
    return error('objective_state', selected.message, selected.code)
  }
  const key = completionKey(pinned, selected.receiptIds)
  // Preserve the exact key and body before the first send; Miotsu replays them on a retry.
  runtime.db.updateMiotsuObjectiveRun(pinned, {
    lastCompletionKey: key,
    lastCompletionReceipts: JSON.stringify(selected.receiptIds)
  })
  // Re-read authority immediately before the remote write, after every awaited read.
  const stillAuthorized = readObjectiveCompletionAuthority(runtime.db, pinned, read.objective)
  if (stillAuthorized !== null) {
    return error('objective_state', stillAuthorized.message, stillAuthorized.code)
  }
  const completed = await completeMiotsuObjectiveApi(opened.access, {
    objectiveId: pinned.objectiveId,
    claimId: reconciled.claim.claimId,
    ifMatchVersion: read.etagVersion,
    idempotencyKey: key,
    revision: pinned.revision,
    graphVersion: pinned.graphVersion,
    executionRef: pinned.executionRef,
    receiptIds: selected.receiptIds
  })
  if (!completed.ok) {
    markFailure(runtime, pinned, completed.error)
    return completed
  }
  return finishCompletion(runtime, opened, pinned, completed, selected.receiptIds, key)
}

async function replayCompletion(
  runtime: MiotsuObjectiveRuntime,
  opened: MiotsuObjectiveOpened,
  association: MiotsuObjectiveRunAssociation,
  read: { objective: MiotsuObjectiveRecord; etagVersion: number },
  requested: readonly string[] | undefined
): Promise<MiotsuObjectiveCompleteResult | null> {
  if (
    association.lastCompletionKey === null ||
    association.lastCompletionReceipts === null ||
    association.claimId === null
  ) {
    return null
  }
  const stored = parseReceiptIds(association.lastCompletionReceipts)
  if (stored === null) {
    return null
  }
  if (requested !== undefined && !sameSet(stored, requested)) {
    return null
  }
  const authority = readObjectiveCompletionAuthority(runtime.db, association, read.objective)
  if (authority !== null) {
    return error('objective_state', authority.message, authority.code)
  }
  const completed = await completeMiotsuObjectiveApi(opened.access, {
    objectiveId: association.objectiveId,
    claimId: association.claimId,
    ifMatchVersion: read.etagVersion,
    idempotencyKey: association.lastCompletionKey,
    revision: association.revision,
    graphVersion: association.graphVersion,
    executionRef: association.executionRef,
    receiptIds: stored
  })
  return completed.ok
    ? await finishCompletion(
        runtime,
        opened,
        association,
        completed,
        stored,
        association.lastCompletionKey ?? completionKey(association, stored)
      )
    : null
}

function finishCompletion(
  runtime: MiotsuObjectiveRuntime,
  opened: MiotsuObjectiveOpened,
  association: MiotsuObjectiveRunAssociation,
  completed: {
    objective: MiotsuObjectiveRecord
    etagVersion: number | null
    replayed: boolean
  },
  receiptIds: readonly string[],
  key: string
): Promise<MiotsuObjectiveCompleteResult> {
  return finishObjectiveCompletion({
    runtime,
    opened,
    association,
    completed,
    receiptIds,
    completionKey: key
  })
}

function parseReceiptIds(value: string): string[] | null {
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Kairo stored this JSON from its own completion request.
    const stored = JSON.parse(value) as unknown
    return Array.isArray(stored) && stored.every((id) => typeof id === 'string') ? stored : null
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
      (row) =>
        row.issue_id === required.issueId &&
        row.issue_kind === required.issueKind &&
        receiptMatchesClaim(row.payload, association)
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

function receiptMatchesClaim(
  payload: string | null,
  association: MiotsuObjectiveRunAssociation
): boolean {
  if (payload === null) {
    return false
  }
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Kairo wrote this payload from a receipt it built.
    const receipt = JSON.parse(payload) as MiotsuObjectiveEvidenceReceipt
    return (
      receipt.objectiveId === association.objectiveId &&
      receipt.claimId === association.claimId &&
      receipt.executionRef === association.executionRef &&
      receipt.revision === association.revision
    )
  } catch {
    return false
  }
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
