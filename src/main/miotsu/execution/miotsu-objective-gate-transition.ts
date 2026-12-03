import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type {
  MiotsuObjectiveIssueBinding,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation
} from '../../../shared/miotsu/miotsu-objective-types'
import { objectiveBindingKey } from './miotsu-objective-execution-binding'
import { readObjectiveExecutionFence } from './miotsu-objective-execution-fence'
import type { MiotsuObjectiveExecutionPorts } from './miotsu-objective-execution-ports'
import {
  retryObjectiveIssueTransition,
  type ObjectiveIssueTransitionResult
} from './miotsu-objective-issue-transition'

/**
 * Moves an accepted issue with the principal's authority before its Task is marked complete.
 * A refusal leaves the accepted work intact and only marks the issue incomplete, so it is retried.
 */
export async function recordObjectiveIssueTransitionAtGate(input: {
  db: OrchestrationDb
  ports: MiotsuObjectiveExecutionPorts
  association: MiotsuObjectiveRunAssociation
  objective: MiotsuObjectiveRecord
  binding: MiotsuObjectiveIssueBinding
}): Promise<'moved' | 'refused' | 'fenced'> {
  const { db, ports, association, objective, binding } = input
  const key = objectiveBindingKey(association)
  const recorded = db.getMiotsuObjectiveIssueBinding(key, binding.issueId)?.transition ?? null
  if (recorded === null) {
    const moved = await transitionIssueAtGate(ports, association, binding.issueId)
    if (!moved.ok) {
      // Authority, not the work, was refused: keep the pull request, merge and receipt, retry later.
      const reason = `issue_transition_refused: ${moved.message}`
      db.setMiotsuObjectiveIssueGate(key, binding.issueId, 'pending', reason)
      await ports.reportStatus?.({
        association,
        objective,
        state: 'blocked',
        message: `Issue ${binding.issueId} is accepted but its Planning transition was refused: ${moved.message} It stays incomplete and the transition will be retried.`
      })
      return 'refused'
    }
    db.setMiotsuObjectiveIssueTransition(key, binding.issueId, moved.transition)
  }
  // A pause or cancel after the transition await leaves the issue incomplete for the next tick.
  return readObjectiveExecutionFence(db, association) === 'live' ? 'moved' : 'fenced'
}

function transitionIssueAtGate(
  ports: MiotsuObjectiveExecutionPorts,
  association: MiotsuObjectiveRunAssociation,
  issueId: number
): Promise<ObjectiveIssueTransitionResult> {
  const transition = ports.transitionIssue
  if (transition === undefined) {
    return Promise.resolve({
      ok: false,
      message:
        'no Planning transition transport exists, so the accepted issue cannot be moved to its completed state.'
    })
  }
  return retryObjectiveIssueTransition(() =>
    transition({ association, issueId, principalId: association.principalId })
  )
}
