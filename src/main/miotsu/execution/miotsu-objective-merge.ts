import type {
  MiotsuObjectiveIssueBinding,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation,
  MiotsuObjectiveRunResult
} from '../../../shared/miotsu/miotsu-objective-types'
import type { MiotsuObjectiveExecutionPorts } from './miotsu-objective-execution-ports'
import { urlNamesRepository } from './miotsu-objective-receipt-values'

/** Merges only after the gate has checked authorization, review and required checks at the head. */
export async function mergeObjectiveIssue(
  ports: MiotsuObjectiveExecutionPorts,
  association: MiotsuObjectiveRunAssociation,
  objective: MiotsuObjectiveRecord,
  binding: MiotsuObjectiveIssueBinding,
  result: MiotsuObjectiveRunResult
): Promise<
  | { ok: true; mergeSha: string; targetBranch?: string; mergedAt?: string }
  | { ok: false; message: string; code?: 'head_moved' | 'merge_failed' | 'unsupported_capability' }
> {
  const merge = ports.merge
  if (merge === undefined) {
    return {
      ok: false,
      message: 'merge unavailable: no executor can satisfy the objective merge authorization.',
      code: 'unsupported_capability'
    }
  }
  const implementationSha = result.implementationSha
  const pullRequest = result.prRefs?.find(
    (reference) =>
      reference.headSha === implementationSha &&
      urlNamesRepository(reference.url, binding.repository)
  )
  if (pullRequest === undefined || implementationSha === undefined) {
    return {
      ok: false,
      message: 'A merge needs a pull request at the observed head in the bound repository.'
    }
  }
  return merge({
    objectiveId: objective.objectiveId,
    issueId: binding.issueId,
    repository: binding.repository,
    baseBranch: binding.baseBranch,
    branch: association.branch,
    method: objective.merge.method,
    prUrl: pullRequest.url,
    implementationSha,
    expectedHeadSha: implementationSha,
    requiredChecks: objective.merge.requiredChecks
  })
}
