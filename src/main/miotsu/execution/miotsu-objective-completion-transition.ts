import type {
  MiotsuObjectiveCompleteResult,
  MiotsuObjectiveIssueTransition,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation,
  MiotsuObjectiveStatusResult
} from '../../../shared/miotsu/miotsu-objective-types'
import { objectiveBindingKey } from './miotsu-objective-execution-binding'
import {
  MIOTSU_PLANNING_TRANSITION_SCOPE,
  retryObjectiveIssueTransition,
  transitionCompletedObjectiveIssue,
  type ObjectiveIssueTransitionResult
} from './miotsu-objective-issue-transition'
import {
  error,
  resolvedOwnerId,
  type MiotsuObjectiveOpened,
  type MiotsuObjectiveRuntime
} from './miotsu-objective-service-context'

/**
 * Finalizes a completion Miotsu already accepted: transition every required issue with the same
 * principal's credential and record the resulting state. A refused transition leaves the completion
 * incomplete instead of recording the objective as done. REQ-236.
 */
export async function finishObjectiveCompletion(input: {
  runtime: MiotsuObjectiveRuntime
  opened: MiotsuObjectiveOpened
  association: MiotsuObjectiveRunAssociation
  completed: Readonly<{
    objective: MiotsuObjectiveRecord
    etagVersion: number | null
    replayed: boolean
  }>
  receiptIds: readonly string[]
  completionKey: string
}): Promise<MiotsuObjectiveCompleteResult> {
  const { runtime, opened, association, completed, receiptIds } = input
  const key = objectiveBindingKey(association)
  const bindings = new Map(
    runtime.db.listMiotsuObjectiveIssueBindings(key).map((binding) => [binding.issueId, binding])
  )
  const recorded = runtime.db.getMiotsuObjectiveExecutionControl(key)?.issueTransitions ?? []
  const transitions: MiotsuObjectiveIssueTransition[] = []
  const transitioned = new Set<number>()
  // A gate records its transition on the binding; it wins over an older aggregate entry.
  for (const binding of bindings.values()) {
    if (binding.transition !== null) {
      transitions.push(binding.transition)
      transitioned.add(binding.issueId)
    }
  }
  for (const entry of recorded) {
    if (!transitioned.has(entry.issueId)) {
      transitions.push(entry)
      transitioned.add(entry.issueId)
    }
  }
  for (const required of completed.objective.requiredWork) {
    // An issue already transitioned by an earlier attempt or its own gate is not moved twice.
    const binding = bindings.get(required.issueId)
    const existing =
      binding?.transition ?? transitions.find((entry) => entry.issueId === required.issueId)
    if (existing !== undefined) {
      if (binding !== undefined && binding.transition === null) {
        runtime.db.setMiotsuObjectiveIssueTransition(key, required.issueId, existing)
      }
      continue
    }
    const result = await transitionIssueWithRetry(runtime, opened, association, required.issueId)
    if (!result.ok) {
      const reason = `completion_incomplete: issue ${required.issueId} is complete but its transition was refused (${result.message}). Miotsu already accepted the objective, but it is not reported complete; retry the completion after granting ${MIOTSU_PLANNING_TRANSITION_SCOPE} (or resume the Run) to finish the transition.`
      runtime.db.updateMiotsuObjectiveExecutionControl(key, {
        outcome: 'blocked',
        outcomeReason: reason,
        issueTransitions: transitions
      })
      return error('objective_state', reason, 'completion_incomplete')
    }
    runtime.db.setMiotsuObjectiveIssueTransition(key, required.issueId, result.transition)
    transitions.push(result.transition)
    transitioned.add(required.issueId)
  }
  const claim = completed.objective.claims.find((entry) => entry.claimId === association.claimId)
  const updated = runtime.db.updateMiotsuObjectiveRun(association, {
    objectiveVersion: completed.etagVersion ?? completed.objective.version,
    objectiveStatus: completed.objective.status,
    claimState: claim?.state ?? 'completed',
    claimVersion: claim?.version ?? association.claimVersion,
    lastCompletionKey: association.lastCompletionKey ?? input.completionKey,
    lastCompletionReceipts: JSON.stringify(receiptIds),
    connectionState: 'retired',
    lastSuccessfulSyncAt: new Date().toISOString(),
    lastError: null
  })
  runtime.db.updateMiotsuObjectiveExecutionControl(key, {
    outcome: 'completed',
    outcomeReason: null,
    completedAt: new Date().toISOString(),
    issueTransitions: transitions
  })
  runtime.db.releaseMiotsuObjectiveLease({
    ...association,
    ownerId: resolvedOwnerId(runtime, association)
  })
  return {
    ok: true,
    association: updated ?? association,
    objective: completed.objective,
    receiptIds
  }
}

/**
 * A later read can prove Miotsu already accepted this Run's completion while a transition is still
 * outstanding. The stored completion key makes the retry safe: no second completion is sent, only
 * the missing transitions are attempted and recorded, so the Run is not stuck after a late refusal.
 */
export async function retryAcceptedObjectiveCompletion(input: {
  runtime: MiotsuObjectiveRuntime
  opened: MiotsuObjectiveOpened
  association: MiotsuObjectiveRunAssociation
  objective: MiotsuObjectiveRecord
  etagVersion: number | null
}): Promise<MiotsuObjectiveCompleteResult | null> {
  const stored = readStoredCompletion(input.association)
  if (stored === null) {
    return null
  }
  return finishObjectiveCompletion({
    runtime: input.runtime,
    opened: input.opened,
    association: input.association,
    completed: {
      objective: input.objective,
      etagVersion: input.etagVersion,
      replayed: true
    },
    receiptIds: stored.receiptIds,
    completionKey: stored.completionKey
  })
}

/** A status read that proves completion already landed resumes the transition, not the status body. */
export async function retryAcceptedStatus(
  runtime: MiotsuObjectiveRuntime,
  opened: MiotsuObjectiveOpened,
  association: MiotsuObjectiveRunAssociation,
  read: { objective: MiotsuObjectiveRecord; etagVersion: number | null },
  reason: string
): Promise<MiotsuObjectiveStatusResult | null> {
  if (
    reason !== 'completed' ||
    read.objective.revision !== association.revision ||
    read.objective.document.graphVersion !== association.graphVersion
  ) {
    return null
  }
  return retryAcceptedCompletionStatus({
    runtime,
    opened,
    association,
    objective: read.objective,
    etagVersion: read.etagVersion
  })
}

export async function retryAcceptedCompletionStatus(input: {
  runtime: MiotsuObjectiveRuntime
  opened: MiotsuObjectiveOpened
  association: MiotsuObjectiveRunAssociation
  objective: MiotsuObjectiveRecord
  etagVersion: number | null
}): Promise<MiotsuObjectiveStatusResult | null> {
  const retried = await retryAcceptedObjectiveCompletion(input)
  return retried === null
    ? null
    : retried.ok
      ? {
          ok: true,
          association: retried.association,
          objective: retried.objective,
          replayed: true
        }
      : retried
}

export function readStoredCompletion(
  association: MiotsuObjectiveRunAssociation
): { completionKey: string; receiptIds: string[] } | null {
  if (association.lastCompletionKey === null || association.lastCompletionReceipts === null) {
    return null
  }
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Kairo stored this JSON from its own completion request.
    const stored = JSON.parse(association.lastCompletionReceipts) as unknown
    if (!Array.isArray(stored) || !stored.every((id) => typeof id === 'string')) {
      return null
    }
    return { completionKey: association.lastCompletionKey, receiptIds: stored }
  } catch {
    return null
  }
}

async function transitionIssueWithRetry(
  runtime: MiotsuObjectiveRuntime,
  opened: MiotsuObjectiveOpened,
  association: MiotsuObjectiveRunAssociation,
  issueId: number
): Promise<ObjectiveIssueTransitionResult> {
  const transition =
    runtime.transitionIssue ??
    ((input) =>
      transitionCompletedObjectiveIssue(input.access, {
        issueId: input.issueId,
        principalId: input.principalId
      }))
  return retryObjectiveIssueTransition(() =>
    transition({
      access: opened.access,
      issueId,
      principalId: association.principalId
    })
  )
}
