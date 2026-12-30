import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type {
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation
} from '../../../shared/miotsu/miotsu-objective-types'
import { objectiveBindingKey } from './miotsu-objective-execution-binding'
import { withWriteTransaction } from './miotsu-objective-execution-write'

export type ObjectiveAuthorityRefusal = Readonly<{ code: string; message: string }>

/**
 * Reads the persisted control, binding and gate in one transaction. A paused objective, a paused
 * issue or a gate that has not passed refuses a completion the public RPC could otherwise forge.
 */
export function readObjectiveCompletionAuthority(
  db: OrchestrationDb,
  association: MiotsuObjectiveRunAssociation,
  objective: MiotsuObjectiveRecord
): ObjectiveAuthorityRefusal | null {
  const key = objectiveBindingKey(association)
  return withWriteTransaction(db, () => {
    const control = db.getMiotsuObjectiveExecutionControl(key)
    if (control?.cancelled === true) {
      return refuse('execution_cancelled', 'The objective execution was cancelled locally.')
    }
    if (control?.paused === true) {
      return refuse(
        'execution_paused',
        control.pauseReason ?? 'The objective execution is paused; completion is not written.'
      )
    }
    for (const required of objective.requiredWork) {
      const binding = db.getMiotsuObjectiveIssueBinding(key, required.issueId)
      if (binding === null) {
        return refuse('evidence_required', `Issue ${required.issueId} is not bound to this Run.`)
      }
      if (binding.paused) {
        return refuse(
          'issue_paused',
          `Issue ${required.issueId} is paused; it cannot complete until the pause is resolved.`
        )
      }
      if (binding.gateState !== 'passed') {
        return refuse(
          'gate_pending',
          `Issue ${required.issueId} has not passed its completion gate (${binding.gateState}).`
        )
      }
      const taskGate = db.tasks.getTaskCompletionGate(binding.taskId)
      if (taskGate?.state !== 'passed') {
        return refuse('gate_pending', `Task ${binding.taskId} has not passed its completion gate.`)
      }
      const evidence = db.getMiotsuObjectiveIssueEvidence(key, required.issueId)
      if (
        evidence === null ||
        evidence.state !== 'verified' ||
        evidence.taskId !== binding.taskId
      ) {
        return refuse(
          'evidence_required',
          `Issue ${required.issueId} has no verified evidence bound to Task ${binding.taskId}.`
        )
      }
    }
    return null
  })
}

/** Evidence may be appended only to a live, unpaused binding that has not failed its gate. */
export function readObjectiveEvidenceAuthority(
  db: OrchestrationDb,
  association: MiotsuObjectiveRunAssociation,
  issueId: number,
  taskId: string | undefined
): ObjectiveAuthorityRefusal | null {
  const key = objectiveBindingKey(association)
  return withWriteTransaction(db, () => {
    const control = db.getMiotsuObjectiveExecutionControl(key)
    if (control?.cancelled === true) {
      return refuse('execution_cancelled', 'The objective execution was cancelled locally.')
    }
    if (control?.paused === true) {
      return refuse(
        'execution_paused',
        control.pauseReason ?? 'The objective execution is paused; no evidence is written.'
      )
    }
    const binding = db.getMiotsuObjectiveIssueBinding(key, issueId)
    if (binding === null || (taskId !== undefined && binding.taskId !== taskId)) {
      return refuse('evidence_required', `Issue ${issueId} is not bound to this Run.`)
    }
    if (binding.paused) {
      return refuse(
        'issue_paused',
        `Issue ${issueId} is paused; it cannot report evidence until the pause is resolved.`
      )
    }
    if (binding.gateState !== 'passed') {
      return refuse(
        binding.gateState === 'failed' ? 'gate_failed' : 'gate_pending',
        `Issue ${issueId} has not passed its completion gate (${binding.gateState}); no evidence is written.`
      )
    }
    return null
  })
}

function refuse(code: string, message: string): ObjectiveAuthorityRefusal {
  return { code, message }
}
