import type {
  MiotsuObjectiveCompleteResult,
  MiotsuObjectiveIssueTransition,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation
} from '../../../shared/miotsu/miotsu-objective-types'
import { objectiveBindingKey } from './miotsu-objective-execution-binding'
import {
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
  const transitions: MiotsuObjectiveIssueTransition[] = []
  for (const required of completed.objective.requiredWork) {
    const result = await transitionIssueWithRetry(runtime, opened, association, required.issueId)
    if (!result.ok) {
      const reason = `completion_incomplete: issue ${required.issueId} is complete but its transition was refused (${result.message}).`
      runtime.db.updateMiotsuObjectiveExecutionControl(key, {
        outcome: 'blocked',
        outcomeReason: reason,
        issueTransitions: transitions
      })
      return error('objective_state', reason, 'completion_incomplete')
    }
    transitions.push(result.transition)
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
  const request = {
    access: opened.access,
    issueId,
    principalId: association.principalId
  }
  const first = await transition(request)
  if (first.ok) {
    return first
  }
  // The local gate stays incomplete; one retry covers a transient provider or lock failure.
  await new Promise((resolve) => setTimeout(resolve, 100))
  return transition(request)
}
