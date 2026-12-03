import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type {
  MiotsuObjectiveIssueBinding,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation
} from '../../../shared/miotsu/miotsu-objective-types'
import { objectiveBindingKey } from './miotsu-objective-execution-binding'
import { readObjectiveExecutionFence } from './miotsu-objective-execution-fence'
import {
  failObjectiveIssueGate,
  type MiotsuObjectiveFailedAttempt
} from './miotsu-objective-execution-gate-failure'
import type { MiotsuObjectiveExecutionPorts } from './miotsu-objective-execution-ports'
import {
  retryObjectiveIssueTransition,
  type ObjectiveIssueTransitionResult
} from './miotsu-objective-issue-transition'

/**
 * Moves an accepted issue with the principal's authority before its Task is marked complete.
 * A refusal fails and pauses only this branch; a duplicate evaluation reuses the recorded move.
 */
export async function recordObjectiveIssueTransitionAtGate(input: {
  db: OrchestrationDb
  ports: MiotsuObjectiveExecutionPorts
  association: MiotsuObjectiveRunAssociation
  objective: MiotsuObjectiveRecord
  binding: MiotsuObjectiveIssueBinding
  pause: (reason: string, actionKey: string) => void
  attempt?: MiotsuObjectiveFailedAttempt
}): Promise<boolean> {
  const { db, ports, association, objective, binding, pause, attempt } = input
  const key = objectiveBindingKey(association)
  const recorded = db.getMiotsuObjectiveIssueBinding(key, binding.issueId)?.transition ?? null
  if (recorded === null) {
    const moved = await transitionIssueAtGate(ports, association, binding.issueId)
    if (!moved.ok) {
      const failure = await failObjectiveIssueGate(
        { db, ports },
        association,
        objective,
        binding,
        'issue_transition_refused',
        moved.message,
        false,
        pause,
        attempt
      )
      if (failure === 'failed') {
        db.setMiotsuObjectiveIssuePaused(
          key,
          binding.issueId,
          true,
          `issue_transition_refused: ${moved.message}`
        )
      }
      return false
    }
    db.setMiotsuObjectiveIssueTransition(key, binding.issueId, moved.transition)
  }
  // A pause or cancel after the transition await leaves the issue incomplete for the next tick.
  return readObjectiveExecutionFence(db, association) === 'live'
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
