import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type {
  MiotsuObjectiveClaim,
  MiotsuObjectiveExecutionAdvance,
  MiotsuObjectiveIssueBinding,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation
} from '../../../shared/miotsu/miotsu-objective-types'
import {
  evaluateMiotsuObjectiveIssueGate,
  verifyMiotsuObjectiveMergePreconditions
} from './miotsu-objective-gate'
import {
  bindMiotsuObjectiveExecution,
  objectiveBindingKey,
  pauseMiotsuObjectiveExecution,
  readMiotsuObjectiveExecutionSnapshot
} from './miotsu-objective-execution-binding'
import {
  defaultObjectiveGateSnapshot,
  dispatchReadyObjectiveTasks
} from './miotsu-objective-execution-dispatch'
import { failObjectiveIssueGate } from './miotsu-objective-execution-gate-failure'
import type { MiotsuObjectiveExecutionPorts } from './miotsu-objective-execution-ports'
import { mergeObjectiveIssue } from './miotsu-objective-merge'

export type MiotsuObjectiveAdvanceEnvironment = Readonly<{
  db: OrchestrationDb
  ports: MiotsuObjectiveExecutionPorts
}>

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
  const claim = objective.claims.find((entry) => entry.claimId === association.claimId)
  if (claim === undefined) {
    return emptyAdvance(false, false)
  }
  const passed: number[] = []
  const failed: number[] = []
  let paused = false
  for (const binding of snapshot.bindings) {
    if (binding.gateState !== 'pending') {
      continue
    }
    const task = db.getTask(binding.taskId)
    if (task?.status !== 'completed') {
      continue
    }
    const outcome = await evaluateAndRecord(
      environment,
      association,
      objective,
      claim,
      binding,
      task.result,
      (reason, actionKey) => pauseMiotsuObjectiveExecution(db, association, reason, actionKey)
    )
    if (outcome === 'passed') {
      passed.push(binding.issueId)
      const after = readMiotsuObjectiveExecutionSnapshot(db, association)
      if (after.control.paused) {
        paused = true
        break
      }
    } else if (outcome === 'failed') {
      failed.push(binding.issueId)
    } else if (outcome === 'paused') {
      failed.push(binding.issueId)
      paused = true
      break
    }
  }
  if (paused) {
    return {
      ok: true,
      dispatched: [],
      passedIssues: passed,
      failedIssues: failed,
      paused: true,
      cancelled: false
    }
  }
  const afterGates = readMiotsuObjectiveExecutionSnapshot(db, association)
  if (afterGates.control.cancelled) {
    return {
      ok: true,
      dispatched: [],
      passedIssues: passed,
      failedIssues: failed,
      paused: false,
      cancelled: true
    }
  }
  if (afterGates.control.paused) {
    return {
      ok: true,
      dispatched: [],
      passedIssues: passed,
      failedIssues: failed,
      paused: true,
      cancelled: false
    }
  }
  const dispatches = await dispatchReadyObjectiveTasks(
    db,
    ports,
    association,
    objective,
    afterGates,
    (reason, actionKey) => {
      pauseMiotsuObjectiveExecution(db, association, reason, actionKey)
    }
  )
  return {
    ok: true,
    dispatched: dispatches.ok ? dispatches.tasks : [],
    passedIssues: passed,
    failedIssues: failed,
    paused: !dispatches.ok,
    cancelled: false
  }
}

type Pause = (reason: string, actionKey: string) => void

async function evaluateAndRecord(
  environment: MiotsuObjectiveAdvanceEnvironment,
  association: MiotsuObjectiveRunAssociation,
  objective: MiotsuObjectiveRecord,
  claim: MiotsuObjectiveClaim,
  binding: MiotsuObjectiveIssueBinding,
  taskResult: string | null,
  pause: Pause
): Promise<'passed' | 'failed' | 'paused'> {
  const { db, ports } = environment
  const snapshot =
    ports.probe === undefined
      ? defaultObjectiveGateSnapshot(taskResult, binding)
      : await ports.probe({ association, objective, binding, taskResult })
  const dependencies = new Map<number, 'pending' | 'passed' | 'failed'>()
  for (const dependency of binding.dependsOn) {
    const dependencyBinding = db.getMiotsuObjectiveIssueBinding(
      objectiveBindingKey(association),
      dependency
    )
    dependencies.set(dependency, dependencyBinding?.gateState ?? 'pending')
  }
  let mergeSha = snapshot.mergeSha
  if (objective.merge.authorized && snapshot.result !== undefined && mergeSha === undefined) {
    const preflight = verifyMiotsuObjectiveMergePreconditions(objective, claim, snapshot.result)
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
    const merged = await mergeObjectiveIssue(
      ports,
      association,
      objective,
      binding,
      snapshot.result
    )
    if (!merged.ok) {
      return failObjectiveIssueGate(
        environment,
        association,
        objective,
        binding,
        'merge_unsupported',
        merged.message,
        true,
        pause
      )
    }
    mergeSha = merged.mergeSha
  }
  const evaluation = evaluateMiotsuObjectiveIssueGate({
    objective,
    claim,
    binding,
    dependencies,
    snapshot: { ...snapshot, ...(mergeSha === undefined ? {} : { mergeSha }) }
  })
  if (!evaluation.ok) {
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
  db.db.exec('BEGIN IMMEDIATE')
  try {
    db.recordTaskResult(binding.taskId, JSON.stringify(evaluation.result))
    db.setTaskCompletionGate(binding.taskId, 'passed')
    db.setMiotsuObjectiveIssueGate(objectiveBindingKey(association), binding.issueId, 'passed')
    db.promoteReadyTasks(binding.taskId)
    db.db.exec('COMMIT')
  } catch (error) {
    if (db.db.isTransaction) {
      db.db.exec('ROLLBACK')
    }
    throw error
  }
  if (ports.reportEvidence !== undefined) {
    const reported = await ports.reportEvidence({
      association,
      objective,
      issueId: binding.issueId,
      taskId: binding.taskId
    })
    if (!reported.ok) {
      return failObjectiveIssueGate(
        environment,
        association,
        objective,
        binding,
        'evidence_rejected',
        reported.error?.message ?? 'Miotsu refused the evidence receipt.',
        false,
        pause
      )
    }
  }
  if (evaluation.pauseForMerge) {
    pause(
      'merge_not_authorized: the objective completed an issue but does not authorize a merge.',
      `merge_not_authorized:${binding.issueId}`
    )
    await ports.reportStatus?.({
      association,
      objective,
      state: 'blocked',
      message: 'Work complete; merge is not authorized by the objective.'
    })
  }
  return 'passed'
}

function emptyAdvance(cancelled: boolean, paused: boolean): MiotsuObjectiveExecutionAdvance {
  return { ok: true, dispatched: [], passedIssues: [], failedIssues: [], paused, cancelled }
}
