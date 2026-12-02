import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type {
  MiotsuObjectiveClaim,
  MiotsuObjectiveIssueBinding,
  MiotsuObjectiveIssueGateSnapshot,
  MiotsuObjectiveObservedEvidence,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation
} from '../../../shared/miotsu/miotsu-objective-types'
import {
  evaluateMiotsuObjectiveIssueGate,
  verifyMiotsuObjectiveMergePreconditions
} from './miotsu-objective-gate'
import {
  objectiveBindingKey,
  pauseMiotsuObjectiveExecution
} from './miotsu-objective-execution-binding'
import { unobservedObjectiveGateSnapshot } from './miotsu-objective-execution-dispatch'
import { failObjectiveIssueGate } from './miotsu-objective-execution-gate-failure'
import type { MiotsuObjectiveExecutionPorts } from './miotsu-objective-execution-ports'
import { deriveObjectiveRunResult } from './miotsu-objective-evidence'
import { mergeObjectiveIssue } from './miotsu-objective-merge'

export type MiotsuObjectiveIssueGateEnvironment = Readonly<{
  db: OrchestrationDb
  ports: MiotsuObjectiveExecutionPorts
}>

export type MiotsuObjectiveIssueOutcome = 'passed' | 'failed' | 'paused' | 'pending'

/** Collects evidence, evaluates one issue gate and records only what the evidence supports. */
export async function runObjectiveIssueGate(
  environment: MiotsuObjectiveIssueGateEnvironment,
  association: MiotsuObjectiveRunAssociation,
  objective: MiotsuObjectiveRecord,
  claim: MiotsuObjectiveClaim,
  binding: MiotsuObjectiveIssueBinding
): Promise<MiotsuObjectiveIssueOutcome> {
  const { db, ports } = environment
  const key = objectiveBindingKey(association)
  const pause = (reason: string, actionKey: string): void => {
    pauseMiotsuObjectiveExecution(db, association, reason, actionKey)
  }
  const observed = await observe(ports, association, objective, binding)
  if (observed === null) {
    await ports.reportStatus?.({
      association,
      objective,
      state: 'blocked',
      message: `Evidence observation failed for issue ${binding.issueId}; it will be retried.`
    })
    return 'pending'
  }
  const recorded = db.getMiotsuObjectiveIssueEvidence(key, binding.issueId)
  const evidence = reuseRecordedEvidence(recorded, observed.evidence)
  let snapshot: MiotsuObjectiveIssueGateSnapshot =
    evidence === undefined ? observed : { ...observed, evidence }
  if (evidence !== undefined) {
    db.upsertMiotsuObjectiveIssueEvidence({
      ...key,
      issueId: binding.issueId,
      taskId: binding.taskId,
      attempt: binding.attempts,
      state: 'collected',
      evidence
    })
  }
  if (
    objective.merge.authorized &&
    evidence?.implementation !== undefined &&
    evidence.merge === undefined
  ) {
    const preflight = deriveObjectiveRunResult(objective, binding, evidence, claim.branch)
    if (!preflight.ok) {
      return failObjectiveIssueGate(
        environment,
        association,
        objective,
        binding,
        preflight.code,
        preflight.message,
        false,
        pause
      )
    }
    const checked = verifyMiotsuObjectiveMergePreconditions(objective, claim, preflight.result)
    if (!checked.ok) {
      return failObjectiveIssueGate(
        environment,
        association,
        objective,
        binding,
        checked.code,
        checked.message,
        false,
        pause
      )
    }
    const merged = await mergeObjectiveIssue(
      ports,
      association,
      objective,
      binding,
      preflight.result
    )
    if (!merged.ok) {
      const conflict = /conflict/i.test(merged.message)
      return failObjectiveIssueGate(
        environment,
        association,
        objective,
        binding,
        conflict ? 'merge_conflict' : 'merge_failed',
        merged.message,
        false,
        pause
      )
    }
    const withMerge: MiotsuObjectiveObservedEvidence = {
      ...evidence,
      merge: {
        mergeSha: merged.mergeSha,
        targetBranch: merged.targetBranch ?? binding.baseBranch,
        method: objective.merge.method,
        mergedAt: merged.mergedAt ?? new Date().toISOString()
      }
    }
    db.upsertMiotsuObjectiveIssueEvidence({
      ...key,
      issueId: binding.issueId,
      taskId: binding.taskId,
      attempt: binding.attempts,
      state: 'collected',
      evidence: withMerge
    })
    snapshot = { ...snapshot, evidence: withMerge, mergeSha: merged.mergeSha }
  }
  const dependencies = new Map<number, 'pending' | 'passed' | 'failed'>()
  for (const dependency of binding.dependsOn) {
    const dependencyBinding = db.getMiotsuObjectiveIssueBinding(key, dependency)
    dependencies.set(dependency, dependencyBinding?.gateState ?? 'pending')
  }
  const evaluation = evaluateMiotsuObjectiveIssueGate({
    objective,
    claim,
    binding,
    dependencies,
    snapshot
  })
  if (!evaluation.ok) {
    db.setMiotsuObjectiveIssueEvidenceState(key, binding.issueId, 'rejected')
    return failObjectiveIssueGate(
      environment,
      association,
      objective,
      binding,
      evaluation.code,
      evaluation.message,
      false,
      pause
    )
  }
  if (evaluation.pauseForMerge) {
    db.setMiotsuObjectiveIssuePaused(
      key,
      binding.issueId,
      true,
      'merge_not_authorized: the objective completed work it does not authorize a merge for.'
    )
    await ports.reportStatus?.({
      association,
      objective,
      state: 'blocked',
      message: `Issue ${binding.issueId} is complete but the objective does not authorize its merge.`
    })
    return 'paused'
  }
  if (ports.reportEvidence === undefined) {
    return failObjectiveIssueGate(
      environment,
      association,
      objective,
      binding,
      'evidence_unsubmitted',
      'No evidence transport exists; the issue cannot complete without an accepted receipt.',
      false,
      pause
    )
  }
  const reported = await ports.reportEvidence({
    association,
    objective,
    issueId: binding.issueId,
    taskId: binding.taskId
  })
  if (!reported.ok) {
    // The implementation already merged; retry the receipt, never the work.
    await ports.reportStatus?.({
      association,
      objective,
      state: 'blocked',
      message: `Issue ${binding.issueId} is verified locally; its receipt is waiting to be accepted.`
    })
    return 'pending'
  }
  db.db.exec('BEGIN IMMEDIATE')
  try {
    db.recordTaskResult(binding.taskId, JSON.stringify(evaluation.result))
    db.setTaskCompletionGate(binding.taskId, 'passed')
    db.setMiotsuObjectiveIssueGate(key, binding.issueId, 'passed')
    db.setMiotsuObjectiveIssueEvidenceState(key, binding.issueId, 'verified')
    db.promoteReadyTasks(binding.taskId)
    db.db.exec('COMMIT')
  } catch (error) {
    if (db.db.isTransaction) {
      db.db.exec('ROLLBACK')
    }
    throw error
  }
  return 'passed'
}

async function observe(
  ports: MiotsuObjectiveExecutionPorts,
  association: MiotsuObjectiveRunAssociation,
  objective: MiotsuObjectiveRecord,
  binding: MiotsuObjectiveIssueBinding
): Promise<MiotsuObjectiveIssueGateSnapshot | null> {
  if (ports.probe === undefined) {
    return unobservedObjectiveGateSnapshot(binding)
  }
  try {
    return await ports.probe({ association, objective, binding, taskResult: null })
  } catch {
    return null
  }
}

/**
 * A retry after a lost receipt reuses the verified observation, so the receipt id and body stay
 * identical and the merge Kairo already performed is never repeated. Rejected evidence is fresh.
 */
function reuseRecordedEvidence(
  recorded: {
    state: 'collected' | 'verified' | 'rejected'
    evidence: MiotsuObjectiveObservedEvidence | null
  } | null,
  observed: MiotsuObjectiveObservedEvidence | undefined
): MiotsuObjectiveObservedEvidence | undefined {
  if (observed === undefined || recorded?.evidence === null || recorded?.evidence === undefined) {
    return observed
  }
  if (recorded.state === 'rejected') {
    return observed
  }
  if (recorded.evidence.implementation?.headSha !== observed.implementation?.headSha) {
    return observed
  }
  return recorded.evidence
}
