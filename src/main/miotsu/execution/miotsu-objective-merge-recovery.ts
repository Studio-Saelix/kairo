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
import { readPrerequisiteMerges } from './miotsu-objective-prerequisite-merges'
import {
  findObjectiveReviewTask,
  objectiveReviewTaskHead,
  objectiveReviewTaskSpec,
  reviewTaskReviewAttempt
} from './miotsu-objective-review-task'

export type MiotsuObjectiveConflictRecovery =
  | { status: 'recovered' }
  | { status: 'paused'; message: string }
  | { status: 'fenced' }

/**
 * Attempts the one allowed recovery. On success the gate re-probes; otherwise only this branch is
 * failed and paused, so independent branches keep running.
 */
export async function recoverOrPauseObjectiveMergeConflict(
  environment: Readonly<{ db: OrchestrationDb; ports: MiotsuObjectiveExecutionPorts }>,
  association: MiotsuObjectiveRunAssociation,
  objective: MiotsuObjectiveRecord,
  binding: MiotsuObjectiveIssueBinding,
  mergeMessage: string,
  pause: (reason: string, actionKey: string) => void,
  attempt?: MiotsuObjectiveFailedAttempt
): Promise<'recovered' | 'fenced' | 'failed' | 'paused'> {
  const recovery = await recoverObjectiveMergeConflict(
    environment,
    association,
    objective,
    binding,
    mergeMessage
  )
  if (recovery.status === 'fenced') {
    return 'fenced'
  }
  if (recovery.status === 'recovered') {
    await environment.ports.reportStatus?.({
      association,
      objective,
      state: 'executing',
      message: `Issue ${binding.issueId} conflicted with ${binding.baseBranch}; rebased once onto the pinned base and is re-observing before any merge.`
    })
    return 'recovered'
  }
  const failure = await failObjectiveIssueGate(
    environment,
    association,
    objective,
    binding,
    'merge_conflict',
    recovery.message,
    false,
    pause,
    attempt
  )
  if (failure === 'failed') {
    environment.db.setMiotsuObjectiveIssuePaused(
      objectiveBindingKey(association),
      binding.issueId,
      true,
      `merge_conflict: ${recovery.message}`
    )
  }
  return failure
}

/**
 * Runs the single automatic conflict recovery: rebase the objective branch onto the pinned base in
 * its workspace and re-run the repository's tests. At most one attempt is recorded per attempt.
 */
export async function recoverObjectiveMergeConflict(
  environment: Readonly<{ db: OrchestrationDb; ports: MiotsuObjectiveExecutionPorts }>,
  association: MiotsuObjectiveRunAssociation,
  objective: MiotsuObjectiveRecord,
  binding: MiotsuObjectiveIssueBinding,
  mergeMessage: string
): Promise<MiotsuObjectiveConflictRecovery> {
  const { db, ports } = environment
  const key = objectiveBindingKey(association)
  const current = db.getMiotsuObjectiveIssueBinding(key, binding.issueId) ?? binding
  if (current.conflictRecoveryAt !== null) {
    return {
      status: 'paused',
      message: withConflictFiles(
        `${mergeMessage}\n\nAn automatic conflict recovery already ran at ${current.conflictRecoveryAt}; this branch needs a manual fix.`,
        parseMergeConflictFiles(mergeMessage)
      )
    }
  }
  const prerequisites = readPrerequisiteMerges(db, key, objective, current)
  if (!prerequisites.ok) {
    return { status: 'paused', message: `${mergeMessage}\n\n${prerequisites.message}` }
  }
  const sync = ports.syncBranch
  if (sync === undefined) {
    return {
      status: 'paused',
      message: withConflictFiles(
        `${mergeMessage}\n\nNo branch adapter can rebase the objective branch onto the base.`,
        parseMergeConflictFiles(mergeMessage)
      )
    }
  }
  if (readObjectiveExecutionFence(db, association) !== 'live') {
    return { status: 'fenced' }
  }
  // Record before the awaited side effect so a crash cannot cause a second automatic attempt.
  db.setMiotsuObjectiveIssueConflictRecovery(key, binding.issueId, new Date().toISOString())
  const recovered = await sync({
    repository: binding.repository,
    branch: association.branch,
    baseBranch: binding.baseBranch,
    requiredMergeShas: prerequisites.mergeShas,
    runTests: true
  })
  if (!recovered.ok) {
    return {
      status: 'paused',
      message: withConflictFiles(
        recovered.message,
        recovered.conflictingFiles ?? parseMergeConflictFiles(recovered.message)
      )
    }
  }
  repinReviewAtRecoveredHead(db, association, objective, current, recovered.headSha)
  return { status: 'recovered' }
}

/** A rebase rewrites the head, so the completed review is re-pinned and re-dispatched there. */
function repinReviewAtRecoveredHead(
  db: OrchestrationDb,
  association: MiotsuObjectiveRunAssociation,
  objective: MiotsuObjectiveRecord,
  binding: MiotsuObjectiveIssueBinding,
  headSha: string
): void {
  const reviewTask = findObjectiveReviewTask(db, {
    runId: association.runId,
    implementationTaskId: binding.taskId,
    attempt: binding.attempts
  })
  if (reviewTask === null || objectiveReviewTaskHead(reviewTask) === headSha) {
    return
  }
  const issueIdentifier =
    objective.document.nodes.find((node) => node.issueId === binding.issueId)?.identifier ??
    String(binding.issueId)
  db.tasks.setTaskSpec(
    reviewTask.id,
    objectiveReviewTaskSpec({
      objectiveId: objective.objectiveId,
      revision: objective.revision,
      issueId: binding.issueId,
      issueIdentifier,
      attempt: binding.attempts,
      reviewAttempt: reviewTaskReviewAttempt(reviewTask),
      headSha,
      repository: binding.repository,
      branch: association.branch,
      baseBranch: binding.baseBranch
    })
  )
  db.tasks.reopenTask(reviewTask.id, 'ready')
}

/** Reads the `Conflicting files:` list the provider's merge blocker reports. */
export function parseMergeConflictFiles(message: string): string[] {
  const lines = message.split('\n')
  const start = lines.findIndex((line) => /conflicting files:/i.test(line))
  if (start === -1) {
    return []
  }
  const files: string[] = []
  for (const line of lines.slice(start + 1)) {
    const match = /^\s*-\s+(.+?)\s*$/.exec(line)
    if (match === null) {
      if (line.trim().length === 0) {
        continue
      }
      break
    }
    files.push(match[1])
  }
  return files
}

export function withConflictFiles(message: string, files: readonly string[]): string {
  if (files.length === 0 || /conflicting files:/i.test(message)) {
    return message
  }
  return `${message}\n\nConflicting files:\n${files.map((file) => `- ${file}`).join('\n')}`
}
