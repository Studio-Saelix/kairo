import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { TaskRow } from '../../runtime/orchestration/db/orchestration-records'
import type {
  MiotsuObjectiveClaim,
  MiotsuObjectiveIssueBinding,
  MiotsuObjectiveIssueGateSnapshot,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation
} from '../../../shared/miotsu/miotsu-objective-types'
import {
  objectiveBindingKey,
  pauseMiotsuObjectiveExecution
} from './miotsu-objective-execution-binding'
import {
  failObjectiveIssueGate,
  failedAttemptFromSnapshot
} from './miotsu-objective-execution-gate-failure'
import type { MiotsuObjectiveExecutionPorts } from './miotsu-objective-execution-ports'
import { readObjectiveReviewTaskReport } from './miotsu-objective-review-provenance'
import {
  readObjectiveReviewDispatchState,
  recoverPrintedObjectiveReview,
  settleReviewAsUnavailable
} from './miotsu-objective-review-recovery'
import {
  createObjectiveReviewTask,
  findObjectiveReviewTask,
  MAX_OBJECTIVE_REVIEW_ATTEMPTS,
  objectiveReviewTaskHead,
  reviewTaskReviewAttempt
} from './miotsu-objective-review-task'
import { observeObjectiveIssue } from './miotsu-objective-issue-observation'

export type ObjectiveReviewStageEnvironment = Readonly<{
  db: OrchestrationDb
  ports: MiotsuObjectiveExecutionPorts
}>

export type ObjectiveReviewStageResult = Readonly<{
  outcome: 'ready' | 'pending' | 'failed' | 'paused'
  /** A probe read after recovering a printed verdict, so the caller evaluates fresh evidence. */
  observed?: MiotsuObjectiveIssueGateSnapshot
}>

/**
 * Creates and dispatches the objective's own review Task, pinned to the observed head, and holds
 * the issue until that Task is completed. No other completed Task can supply the verdict. REQ-237.
 * A completed review without a pinned Verdict/Commit is retried within a bound instead of failing
 * the issue on the first prose-only report.
 */
export async function advanceObjectiveReview(
  environment: ObjectiveReviewStageEnvironment,
  association: MiotsuObjectiveRunAssociation,
  objective: MiotsuObjectiveRecord,
  claim: MiotsuObjectiveClaim,
  binding: MiotsuObjectiveIssueBinding,
  observed: MiotsuObjectiveIssueGateSnapshot
): Promise<ObjectiveReviewStageResult> {
  const { db, ports } = environment
  const key = objectiveBindingKey(association)
  const pause = (reason: string, actionKey: string): void => {
    pauseMiotsuObjectiveExecution(db, association, reason, actionKey)
  }
  let headSha = observed.evidence?.implementation?.headSha
  const attempt = failedAttemptFromSnapshot(observed)
  const failWithoutHead = (): Promise<'failed' | 'paused'> =>
    failObjectiveIssueGate(
      environment,
      association,
      objective,
      binding,
      'review_unavailable',
      `No observed implementation commit exists for issue ${binding.issueId}; a review cannot be pinned.`,
      false,
      pause,
      attempt
    )
  const issueIdentifier =
    observed.evidence?.issue.identifier ??
    objective.document.nodes.find((node) => node.issueId === binding.issueId)?.identifier
  const freshBinding = (): MiotsuObjectiveIssueBinding =>
    db.getMiotsuObjectiveIssueBinding(key, binding.issueId) ?? binding
  let reviewTask = findObjectiveReviewTask(db, {
    runId: association.runId,
    implementationTaskId: binding.taskId,
    attempt: binding.attempts
  })

  const pauseForExhaustion = async (lastReason: string): Promise<'paused'> => {
    const reason = `review_attempts_exhausted: ${MAX_OBJECTIVE_REVIEW_ATTEMPTS} review attempts for issue ${binding.issueId} produced no pinned Verdict and Commit at ${headSha}. Last reason: ${lastReason} Retry issue ${binding.issueId} to request a fresh review.`
    db.setMiotsuObjectiveIssuePaused(key, binding.issueId, true, reason)
    await ports.reportStatus?.({
      association,
      objective,
      state: 'blocked',
      message: reason
    })
    return 'paused'
  }

  const createNextReview = (): TaskRow => {
    if (headSha === undefined) {
      throw new Error(`Issue ${binding.issueId} has no observed head to pin a review to.`)
    }
    const previousAttempt = reviewTask === null ? 0 : reviewTaskReviewAttempt(reviewTask)
    const updated = db.incrementMiotsuObjectiveIssueReviewAttempt(
      key,
      binding.issueId,
      previousAttempt
    )
    const reviewAttempt = updated?.reviewAttempts ?? previousAttempt + 1
    return createObjectiveReviewTask(db, {
      runId: association.runId,
      implementationTaskId: binding.taskId,
      objectiveId: objective.objectiveId,
      revision: objective.revision,
      binding: freshBinding(),
      issueIdentifier: issueIdentifier ?? String(binding.issueId),
      reviewAttempt,
      headSha,
      branch: claim.branch
    })
  }

  const recordAttemptFailure = (message: string): void => {
    const current = freshBinding()
    // A Task may predate this counter (an upgraded store); the Task ordinal is the real attempt.
    const recordedAttempts =
      reviewTask === null
        ? current.reviewAttempts
        : Math.max(current.reviewAttempts, reviewTaskReviewAttempt(reviewTask))
    if (current.reviewFailures < recordedAttempts) {
      db.recordMiotsuObjectiveIssueReviewFailure(key, binding.issueId, message)
    }
  }

  const retryAfterFailure = async (message: string): Promise<'pending' | 'paused' | 'failed'> => {
    if (headSha === undefined) {
      return failWithoutHead()
    }
    recordAttemptFailure(message)
    if (freshBinding().reviewFailures >= MAX_OBJECTIVE_REVIEW_ATTEMPTS) {
      return pauseForExhaustion(message)
    }
    reviewTask = createNextReview()
    return dispatchReview(reviewTask)
  }

  const retryAfterHeadMove = async (
    pinnedHead: string
  ): Promise<'pending' | 'paused' | 'failed'> => {
    if (headSha === undefined) {
      return failWithoutHead()
    }
    const message = `review_head_moved: review Task ${reviewTask?.id ?? 'unknown'} was pinned to ${pinnedHead}, but the issue head is now ${headSha}; re-reviewing the new head.`
    recordAttemptFailure(message)
    if (freshBinding().reviewFailures >= MAX_OBJECTIVE_REVIEW_ATTEMPTS) {
      return failObjectiveIssueGate(
        environment,
        association,
        objective,
        binding,
        'review_head_moved',
        `The issue head kept moving across ${MAX_OBJECTIVE_REVIEW_ATTEMPTS} review attempts; the last review was pinned to ${pinnedHead} but the head is ${headSha}.`,
        false,
        pause,
        attempt
      )
    }
    reviewTask = createNextReview()
    return dispatchReview(reviewTask)
  }

  const dispatchReview = async (task: TaskRow): Promise<'pending' | 'failed' | 'paused'> => {
    if (headSha === undefined) {
      return failWithoutHead()
    }
    if (ports.dispatch === undefined) {
      return failObjectiveIssueGate(
        environment,
        association,
        objective,
        binding,
        'review_unavailable',
        'No dispatch adapter can launch the objective review Task.',
        false,
        pause,
        attempt
      )
    }
    const launched = await ports.dispatch({
      runId: binding.runId,
      taskId: task.id,
      issueId: binding.issueId,
      issueKind: binding.issueKind,
      repository: binding.repository,
      baseBranch: binding.baseBranch,
      branch: claim.branch,
      allowedPaths: [],
      maxFilesChanged: objective.policy.maxFilesChanged,
      timeoutSeconds: objective.constraints.timeoutSeconds,
      workerClass: objective.constraints.workerClass,
      modelClass: objective.constraints.modelClass,
      maxConcurrentWorkers: Math.min(
        objective.constraints.maxConcurrentWorkers,
        objective.policy.maxConcurrentIssues
      ),
      role: 'review',
      reviewOfTaskId: binding.taskId,
      reviewHeadSha: headSha,
      reviewAttempt: binding.attempts
    })
    if (!launched.ok) {
      return failObjectiveIssueGate(
        environment,
        association,
        objective,
        binding,
        'review_unavailable',
        `The review Task could not be launched: ${launched.message}`,
        false,
        pause,
        attempt
      )
    }
    return 'pending'
  }

  if (reviewTask === null) {
    if (headSha === undefined) {
      return { outcome: await failWithoutHead() }
    }
    if (freshBinding().reviewFailures >= MAX_OBJECTIVE_REVIEW_ATTEMPTS) {
      return { outcome: await pauseForExhaustion('No review Task remained to dispatch.') }
    }
    reviewTask = createNextReview()
    return { outcome: await dispatchReview(reviewTask) }
  }
  // A verdict the worker printed before ending is evidence even if worker_done never arrived.
  const recovered = recoverPrintedObjectiveReview(db, {
    runId: association.runId,
    implementationTaskId: binding.taskId,
    attempt: binding.attempts
  })
  if (recovered) {
    reviewTask = db.tasks.getTask(reviewTask.id) ?? reviewTask
  }
  let fresh = observed
  if (recovered && reviewTask.status === 'completed') {
    // The probe read before recovery cannot supply this verdict: read the current head and state again.
    fresh = await observeObjectiveIssue(ports, association, objective, binding)
    if (fresh.observationError !== undefined) {
      return { outcome: 'pending' }
    }
    headSha = fresh.evidence?.implementation?.headSha
  }
  if (reviewTask.status === 'completed') {
    const pinnedHead = objectiveReviewTaskHead(reviewTask)
    if (pinnedHead !== null && headSha !== undefined && pinnedHead !== headSha) {
      // The head moved after this review was pinned: that is transient, so re-review the new head.
      return { outcome: await retryAfterHeadMove(pinnedHead) }
    }
    const reportHead = headSha ?? pinnedHead
    if (reportHead === null || reportHead === undefined) {
      return { outcome: await failWithoutHead() }
    }
    const report = readObjectiveReviewTaskReport(db, {
      runId: association.runId,
      implementationTaskId: binding.taskId,
      implementationHeadSha: reportHead,
      attempt: binding.attempts
    })
    if (report.ok) {
      return { outcome: 'ready', ...(recovered ? { observed: fresh } : {}) }
    }
    return { outcome: await retryAfterFailure(report.message) }
  }
  if (reviewTask.status === 'failed' || reviewTask.status === 'blocked') {
    return {
      outcome: await retryAfterFailure(
        `Review Task ${reviewTask.id} ${reviewTask.status}; the issue cannot pass without its verdict.`
      )
    }
  }
  if (reviewTask.status === 'dispatched') {
    const state = readObjectiveReviewDispatchState(
      db,
      reviewTask,
      objective.constraints.timeoutSeconds
    )
    if (state.ended) {
      if (headSha === undefined) {
        return { outcome: await failWithoutHead() }
      }
      const message = `review_unavailable: review Task ${reviewTask.id} ended without a complete Verdict and Commit at ${headSha}; its recorded output has no pinned verdict.`
      settleReviewAsUnavailable(db, reviewTask, message)
      return { outcome: await retryAfterFailure(message) }
    }
    if (state.timedOut) {
      if (headSha === undefined) {
        return { outcome: await failWithoutHead() }
      }
      const seconds = Math.round(state.timeoutMs / 1000)
      const message = `review_unavailable: review_timeout: review Task ${reviewTask.id} stayed ${state.dispatch?.status ?? 'dispatched'} with no output for the ${seconds}s task timeout at ${headSha}.`
      settleReviewAsUnavailable(db, reviewTask, message)
      return { outcome: await retryAfterFailure(message) }
    }
  }
  if (reviewTask.status === 'ready') {
    // A Task whose Dispatch ended returns to ready: it is a failed attempt, not a fresh one.
    if (db.dispatches.getDispatchContext(reviewTask.id) === undefined) {
      return { outcome: await dispatchReview(reviewTask) }
    }
    if (headSha === undefined) {
      return { outcome: await failWithoutHead() }
    }
    const message = `review_unavailable: review Task ${reviewTask.id} ended without a complete Verdict and Commit at ${headSha}; its recorded output has no pinned verdict.`
    settleReviewAsUnavailable(db, reviewTask, message)
    return { outcome: await retryAfterFailure(message) }
  }
  return { outcome: 'pending' }
}
