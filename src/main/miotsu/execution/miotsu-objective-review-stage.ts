import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type {
  MiotsuObjectiveClaim,
  MiotsuObjectiveIssueBinding,
  MiotsuObjectiveIssueGateSnapshot,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation
} from '../../../shared/miotsu/miotsu-objective-types'
import { pauseMiotsuObjectiveExecution } from './miotsu-objective-execution-binding'
import { failObjectiveIssueGate } from './miotsu-objective-execution-gate-failure'
import type { MiotsuObjectiveExecutionPorts } from './miotsu-objective-execution-ports'
import { createObjectiveReviewTask, findObjectiveReviewTask } from './miotsu-objective-review-task'

export type ObjectiveReviewStageEnvironment = Readonly<{
  db: OrchestrationDb
  ports: MiotsuObjectiveExecutionPorts
}>

/**
 * Creates and dispatches the objective's own review Task, pinned to the observed head, and holds
 * the issue until that Task is completed. No other completed Task can supply the verdict. REQ-237.
 */
export async function advanceObjectiveReview(
  environment: ObjectiveReviewStageEnvironment,
  association: MiotsuObjectiveRunAssociation,
  objective: MiotsuObjectiveRecord,
  claim: MiotsuObjectiveClaim,
  binding: MiotsuObjectiveIssueBinding,
  observed: MiotsuObjectiveIssueGateSnapshot
): Promise<'ready' | 'pending' | 'failed' | 'paused'> {
  const { db, ports } = environment
  const pause = (reason: string, actionKey: string): void => {
    pauseMiotsuObjectiveExecution(db, association, reason, actionKey)
  }
  let reviewTask = findObjectiveReviewTask(db, {
    runId: association.runId,
    implementationTaskId: binding.taskId,
    attempt: binding.attempts
  })
  if (reviewTask === null) {
    const headSha = observed.evidence?.implementation?.headSha
    if (headSha === undefined) {
      return failObjectiveIssueGate(
        environment,
        association,
        objective,
        binding,
        'review_unavailable',
        `No observed implementation commit exists for issue ${binding.issueId}; a review cannot be pinned.`,
        false,
        pause
      )
    }
    const issueIdentifier =
      observed.evidence?.issue.identifier ??
      objective.document.nodes.find((node) => node.issueId === binding.issueId)?.identifier
    reviewTask = createObjectiveReviewTask(db, {
      runId: association.runId,
      implementationTaskId: binding.taskId,
      objectiveId: objective.objectiveId,
      revision: objective.revision,
      binding,
      issueIdentifier: issueIdentifier ?? String(binding.issueId),
      headSha,
      branch: claim.branch
    })
  }
  if (reviewTask.status === 'failed' || reviewTask.status === 'blocked') {
    return failObjectiveIssueGate(
      environment,
      association,
      objective,
      binding,
      'review_failed',
      `Review Task ${reviewTask.id} ${reviewTask.status}; the issue cannot pass without its verdict.`,
      false,
      pause
    )
  }
  if (reviewTask.status === 'completed') {
    return 'ready'
  }
  if (reviewTask.status === 'ready') {
    if (ports.dispatch === undefined) {
      return failObjectiveIssueGate(
        environment,
        association,
        objective,
        binding,
        'review_unavailable',
        'No dispatch adapter can launch the objective review Task.',
        false,
        pause
      )
    }
    const launched = await ports.dispatch({
      runId: binding.runId,
      taskId: reviewTask.id,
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
      reviewHeadSha: observed.evidence?.implementation?.headSha ?? '',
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
        pause
      )
    }
    return 'pending'
  }
  return 'pending'
}
