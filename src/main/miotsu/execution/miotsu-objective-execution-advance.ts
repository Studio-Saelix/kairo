import type {
  MiotsuObjectiveExecutionAdvance,
  MiotsuObjectiveExecutionOutcome,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation
} from '../../../shared/miotsu/miotsu-objective-types'
import {
  bindMiotsuObjectiveExecution,
  objectiveBindingKey,
  pauseMiotsuObjectiveExecution,
  readMiotsuObjectiveExecutionSnapshot
} from './miotsu-objective-execution-binding'
import { completeObjectiveExecution } from './miotsu-objective-completion-execution'
import { settlePendingObjectiveAttemptRetirements } from './miotsu-objective-attempt-retirement-recovery'
import { dispatchReadyObjectiveTasks } from './miotsu-objective-execution-dispatch'
import {
  runObjectiveIssueGate,
  type MiotsuObjectiveIssueGateEnvironment,
  type MiotsuObjectiveIssueOutcome
} from './miotsu-objective-execution-issue'
export type MiotsuObjectiveAdvanceEnvironment = MiotsuObjectiveIssueGateEnvironment

/** Advances gates and dispatch for one association; the existing scheduler tick calls this. */
export async function advanceMiotsuObjectiveExecution(
  environment: MiotsuObjectiveAdvanceEnvironment,
  association: MiotsuObjectiveRunAssociation,
  objective: MiotsuObjectiveRecord
): Promise<MiotsuObjectiveExecutionAdvance> {
  const { db, ports } = environment
  const bound = bindMiotsuObjectiveExecution(db, association, objective)
  if (!bound.ok) {
    if (bound.code === 'objective_scope_expanded') {
      await ports.reportStatus?.({
        association,
        objective,
        state: 'blocked',
        message: bound.message
      })
      return emptyAdvance(false, true)
    }
    return emptyAdvance(bound.code === 'execution_controls_cancelled', false)
  }
  const snapshot = readMiotsuObjectiveExecutionSnapshot(db, association)
  if (snapshot.control.cancelled) {
    return emptyAdvance(true, false)
  }
  if (snapshot.control.paused) {
    return emptyAdvance(false, true)
  }
  if (snapshot.control.outcome === 'completed') {
    return completedAdvance([], [])
  }
  const claim = objective.claims.find((entry) => entry.claimId === association.claimId)
  if (claim === undefined) {
    return emptyAdvance(false, false)
  }
  const passed: number[] = []
  const failed: number[] = []
  const pausedIssues: number[] = []
  const mergedThisTick = new Set<number>()
  let receiptPending = false
  const key = objectiveBindingKey(association)
  for (const binding of snapshot.bindings) {
    if (binding.gateState === 'failed' || binding.paused) {
      continue
    }
    // A passed gate with verified evidence is done; a passed gate with collected evidence retries.
    const evidence = db.getMiotsuObjectiveIssueEvidence(
      {
        installationId: association.installationId,
        apiOrigin: association.apiOrigin,
        account: association.account,
        objectiveId: association.objectiveId,
        revision: association.revision
      },
      binding.issueId
    )
    if (binding.gateState === 'passed' && evidence?.state === 'verified') {
      continue
    }
    const task = db.tasks.getTask(binding.taskId)
    if (task?.status !== 'completed') {
      continue
    }
    const mergeBefore = db.getMiotsuObjectiveIssueEvidence(key, binding.issueId)?.evidence?.merge
      ?.mergeSha
    const outcome: MiotsuObjectiveIssueOutcome = await runObjectiveIssueGate(
      environment,
      association,
      objective,
      claim,
      binding
    )
    if (outcome === 'passed') {
      passed.push(binding.issueId)
      const mergeAfter = db.getMiotsuObjectiveIssueEvidence(key, binding.issueId)?.evidence?.merge
        ?.mergeSha
      if (mergeAfter !== undefined && mergeAfter !== mergeBefore) {
        mergedThisTick.add(binding.issueId)
      }
      if (readMiotsuObjectiveExecutionSnapshot(db, association).control.paused) {
        return blockedAdvance(passed, failed, pausedIssues, true)
      }
    } else if (outcome === 'failed') {
      failed.push(binding.issueId)
    } else if (outcome === 'paused') {
      pausedIssues.push(binding.issueId)
    } else {
      receiptPending = true
    }
  }
  const afterGates = readMiotsuObjectiveExecutionSnapshot(db, association)
  if (afterGates.control.cancelled) {
    return cancelledAdvance(passed, failed, pausedIssues)
  }
  if (afterGates.control.paused) {
    return blockedAdvance(passed, failed, pausedIssues, true)
  }
  // Sibling gates run first, so a completed sibling merges before retirement may reset the branch.
  // A deferred retirement waits here until every sibling is dispatched, opened or merged, or failed.
  const retirement = await settlePendingObjectiveAttemptRetirements(
    environment,
    association,
    objective
  )
  if (retirement.blocked) {
    return blockedAdvance(passed, failed, pausedIssues, true)
  }
  const completion = await completeObjectiveExecution(
    environment,
    association,
    objective,
    afterGates
  )
  if (completion.completed) {
    return completedAdvance(passed, failed, pausedIssues)
  }
  if (completion.pending) {
    receiptPending = true
  }
  const dispatches = await dispatchReadyObjectiveTasks(
    db,
    ports,
    association,
    objective,
    afterGates,
    (reason, actionKey) => {
      pauseMiotsuObjectiveExecution(db, association, reason, actionKey)
    },
    mergedThisTick
  )
  if (!dispatches.ok && dispatches.cancelled) {
    return cancelledAdvance(passed, failed, pausedIssues)
  }
  const outcome: MiotsuObjectiveExecutionOutcome =
    failed.length > 0 || pausedIssues.length > 0 || receiptPending ? 'blocked' : 'running'
  return {
    ok: true,
    dispatched: dispatches.ok ? dispatches.tasks : [],
    passedIssues: passed,
    failedIssues: failed,
    pausedIssues,
    paused: !dispatches.ok,
    cancelled: false,
    objectiveCompleted: false,
    completionPending: receiptPending,
    outcome,
    dispatchFailure: dispatches.ok ? null : (dispatches.reason ?? 'dispatch failed')
  }
}

function completedAdvance(
  passed: readonly number[],
  failed: readonly number[],
  pausedIssues: readonly number[] = []
): MiotsuObjectiveExecutionAdvance {
  return {
    ok: true,
    dispatched: [],
    passedIssues: passed,
    failedIssues: failed,
    pausedIssues,
    paused: false,
    cancelled: false,
    objectiveCompleted: true,
    completionPending: false,
    outcome: 'completed',
    dispatchFailure: null
  }
}

function blockedAdvance(
  passed: readonly number[],
  failed: readonly number[],
  pausedIssues: readonly number[],
  paused: boolean
): MiotsuObjectiveExecutionAdvance {
  return {
    ok: true,
    dispatched: [],
    passedIssues: passed,
    failedIssues: failed,
    pausedIssues,
    paused,
    cancelled: false,
    objectiveCompleted: false,
    completionPending: false,
    outcome: 'blocked',
    dispatchFailure: null
  }
}

function cancelledAdvance(
  passed: readonly number[],
  failed: readonly number[],
  pausedIssues: readonly number[]
): MiotsuObjectiveExecutionAdvance {
  return {
    ok: true,
    dispatched: [],
    passedIssues: passed,
    failedIssues: failed,
    pausedIssues,
    paused: false,
    cancelled: true,
    objectiveCompleted: false,
    completionPending: false,
    outcome: 'cancelled',
    dispatchFailure: null
  }
}

function emptyAdvance(cancelled: boolean, paused: boolean): MiotsuObjectiveExecutionAdvance {
  return {
    ok: true,
    dispatched: [],
    passedIssues: [],
    failedIssues: [],
    pausedIssues: [],
    paused,
    cancelled,
    objectiveCompleted: false,
    completionPending: false,
    outcome: cancelled ? 'cancelled' : paused ? 'blocked' : 'running',
    dispatchFailure: null
  }
}
