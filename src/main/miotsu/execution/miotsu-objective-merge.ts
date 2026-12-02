import type {
  MiotsuObjectiveIssueBinding,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation,
  MiotsuObjectiveRunResult
} from '../../../shared/miotsu/miotsu-objective-types'
import type { MiotsuObjectiveExecutionPorts } from './miotsu-objective-execution-ports'

/** Merges only after the gate has checked authorization, review and required checks at the head. */
export async function mergeObjectiveIssue(
  ports: MiotsuObjectiveExecutionPorts,
  association: MiotsuObjectiveRunAssociation,
  objective: MiotsuObjectiveRecord,
  binding: MiotsuObjectiveIssueBinding,
  result: MiotsuObjectiveRunResult
): Promise<
  | { ok: true; mergeSha: string; targetBranch?: string; mergedAt?: string }
  | { ok: false; message: string }
> {
  const merge = ports.merge
  if (merge === undefined) {
    return {
      ok: false,
      message: 'No merge executor can satisfy the objective merge authorization.'
    }
  }
  const pullRequest = result.prRefs?.[0]
  if (pullRequest === undefined || result.implementationSha === undefined) {
    return { ok: false, message: 'A merge needs a pull request and an implementation SHA.' }
  }
  return merge({
    objectiveId: objective.objectiveId,
    issueId: binding.issueId,
    repository: binding.repository,
    baseBranch: binding.baseBranch,
    branch: association.branch,
    method: objective.merge.method,
    prUrl: pullRequest.url,
    implementationSha: result.implementationSha,
    requiredChecks: objective.merge.requiredChecks
  })
}
