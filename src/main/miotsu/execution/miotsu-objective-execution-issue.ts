import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type {
  MiotsuObjectiveClaim,
  MiotsuObjectiveIssueBinding,
  MiotsuObjectiveIssueGateSnapshot,
  MiotsuObjectiveObservedEvidence,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation
} from '../../../shared/miotsu/miotsu-objective-types'
import { evaluateMiotsuObjectiveIssueGate } from './miotsu-objective-gate'
import {
  objectiveBindingKey,
  pauseMiotsuObjectiveExecution
} from './miotsu-objective-execution-binding'
import { readObjectiveExecutionFence } from './miotsu-objective-execution-fence'
import {
  failObjectiveIssueGate,
  failedAttemptFromSnapshot
} from './miotsu-objective-execution-gate-failure'
import type { MiotsuObjectiveExecutionPorts } from './miotsu-objective-execution-ports'
import { mergeObjectiveIssue } from './miotsu-objective-merge'
import { recoverOrPauseObjectiveMergeConflict } from './miotsu-objective-merge-recovery'
import { recordObjectiveIssueTransitionAtGate } from './miotsu-objective-gate-transition'
import { recoverPrintedObjectiveReview } from './miotsu-objective-review-recovery'
import { advanceObjectiveReview } from './miotsu-objective-review-stage'
import { observeObjectiveIssue, reuseRecordedEvidence } from './miotsu-objective-issue-observation'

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
  binding: MiotsuObjectiveIssueBinding,
  mergeRetries = 0
): Promise<MiotsuObjectiveIssueOutcome> {
  const { db, ports } = environment
  const key = objectiveBindingKey(association)
  const pause = (reason: string, actionKey: string): void => {
    pauseMiotsuObjectiveExecution(db, association, reason, actionKey)
  }
  // Settle a printed verdict before the probe reads review evidence, so one tick can consume it.
  if (binding.issueKind === 'code') {
    recoverPrintedObjectiveReview(db, {
      runId: association.runId,
      implementationTaskId: binding.taskId,
      attempt: binding.attempts
    })
  }
  let observed = await observeObjectiveIssue(ports, association, objective, binding)
  let attempt = failedAttemptFromSnapshot(observed)
  const fail = (
    code: string,
    message: string,
    unsupported = false
  ): Promise<MiotsuObjectiveIssueOutcome> =>
    failObjectiveIssueGate(
      environment,
      association,
      objective,
      binding,
      code,
      message,
      unsupported,
      pause,
      attempt
    )
  // A cancel, pause or superseded revision during the awaited probe fences the merge.
  const afterProbe = readObjectiveExecutionFence(db, association)
  if (afterProbe !== 'live') {
    return 'paused'
  }
  // The observation refusal names what is actually missing; a review Task can never mask it.
  if (observed.observationError !== undefined) {
    return fail(observed.observationCode ?? 'evidence_missing', observed.observationError)
  }
  if (binding.issueKind === 'code') {
    const review = await advanceObjectiveReview(
      environment,
      association,
      objective,
      claim,
      binding,
      observed
    )
    if (review.outcome !== 'ready') {
      return review.outcome
    }
    // A verdict recovered after the probe must be evaluated against that later read, not the old one.
    if (review.observed !== undefined) {
      observed = review.observed
      attempt = failedAttemptFromSnapshot(observed)
    }
  }
  const recorded = db.getMiotsuObjectiveIssueEvidence(key, binding.issueId)
  const current = db.getMiotsuObjectiveIssueBinding(key, binding.issueId)
  if (current?.gateState === 'failed') {
    return 'pending'
  }
  // A passed gate with unverified evidence is a lost receipt: retry the receipt, not the work.
  if (current?.gateState === 'passed' && recorded?.state === 'verified') {
    return 'pending'
  }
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
  const dependencies = new Map<number, 'pending' | 'passed' | 'failed'>()
  for (const dependency of binding.dependsOn) {
    const dependencyBinding = db.getMiotsuObjectiveIssueBinding(key, dependency)
    dependencies.set(dependency, dependencyBinding?.gateState ?? 'pending')
  }
  const mergeAuthorized = binding.issueKind === 'code' && objective.merge.authorized
  const preflight = evaluateMiotsuObjectiveIssueGate({
    objective,
    claim,
    binding,
    dependencies,
    snapshot,
    allowMissingMerge: mergeAuthorized && evidence?.merge === undefined
  })
  if (!preflight.ok) {
    db.setMiotsuObjectiveIssueEvidenceState(key, binding.issueId, 'rejected')
    return fail(preflight.code, preflight.message)
  }
  if (preflight.pauseForMerge) {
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
  if (mergeAuthorized && evidence !== undefined && evidence.merge === undefined) {
    // Re-read authority immediately before the irreversible side effect.
    if (readObjectiveExecutionFence(db, association) !== 'live') {
      return 'paused'
    }
    const merged = await mergeObjectiveIssue(
      ports,
      association,
      objective,
      binding,
      preflight.result
    )
    if (!merged.ok) {
      if (merged.code === 'head_moved' && mergeRetries < 1) {
        // The observed head is stale: observe and evaluate again, never merge the stale head.
        await ports.reportStatus?.({
          association,
          objective,
          state: 'blocked',
          message: `Issue ${binding.issueId} moved after review; re-observing before any merge.`
        })
        return runObjectiveIssueGate(environment, association, objective, claim, binding, 1)
      }
      const conflict = /conflict/i.test(merged.message)
      if (conflict) {
        const recovery = await recoverOrPauseObjectiveMergeConflict(
          environment,
          association,
          objective,
          binding,
          merged.message,
          pause,
          attempt
        )
        if (recovery === 'recovered') {
          return runObjectiveIssueGate(environment, association, objective, claim, binding)
        }
        return recovery === 'fenced' ? 'paused' : recovery
      }
      return fail('merge_failed', merged.message)
    }
    // A pause or cancel after the merge await fences the rest of this side effect.
    if (readObjectiveExecutionFence(db, association) !== 'live') {
      return 'paused'
    }
    if (db.getMiotsuObjectiveIssueBinding(key, binding.issueId)?.gateState !== 'pending') {
      return 'pending'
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
  const evaluation = evaluateMiotsuObjectiveIssueGate({
    objective,
    claim,
    binding,
    dependencies,
    snapshot
  })
  if (!evaluation.ok) {
    db.setMiotsuObjectiveIssueEvidenceState(key, binding.issueId, 'rejected')
    return fail(evaluation.code, evaluation.message)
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
    return fail(
      'evidence_unsubmitted',
      'No evidence transport exists; the issue cannot complete without an accepted receipt.'
    )
  }
  // The local gate has passed; the evidence RPC may now submit the receipt for this binding.
  db.setMiotsuObjectiveIssueGate(key, binding.issueId, 'passed')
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
  const postSubmit = readObjectiveExecutionFence(db, association)
  if (postSubmit !== 'live') {
    return 'paused'
  }
  // The receipt is accepted; move the issue before marking it complete or unlocking dependents.
  const transitioned = await recordObjectiveIssueTransitionAtGate({
    db,
    ports,
    association,
    objective,
    binding
  })
  if (transitioned === 'fenced') {
    return 'paused'
  }
  // A refused transition keeps the accepted work; the next tick retries only the move.
  if (transitioned === 'refused') {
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
