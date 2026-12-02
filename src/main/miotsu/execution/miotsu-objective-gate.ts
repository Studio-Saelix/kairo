import type {
  MiotsuObjectiveClaim,
  MiotsuObjectiveIssueBinding,
  MiotsuObjectiveIssueGateEvaluation,
  MiotsuObjectiveIssueGateSnapshot,
  MiotsuObjectiveRecord
} from '../../../shared/miotsu/miotsu-objective-types'
import { buildMiotsuObjectiveReceipt } from './miotsu-objective-receipt'

/**
 * Evaluates one issue's completion gate from facts observed independently of the worker. The
 * receipt builder still enforces the objective mapping, paths, criteria, tests, CI, review and
 * merge authorization. REQ-229/REQ-236/REQ-237/REQ-238/REQ-243.
 */
export function evaluateMiotsuObjectiveIssueGate(input: {
  objective: MiotsuObjectiveRecord
  claim: MiotsuObjectiveClaim
  binding: MiotsuObjectiveIssueBinding
  dependencies: ReadonlyMap<number, 'pending' | 'passed' | 'failed'>
  snapshot: MiotsuObjectiveIssueGateSnapshot
}): MiotsuObjectiveIssueGateEvaluation {
  const { objective, claim, binding, dependencies, snapshot } = input
  if (!snapshot.issuePresent) {
    return refuse(
      'issue_context_missing',
      `Issue ${binding.issueId} is no longer readable in Miotsu.`
    )
  }
  for (const dependency of binding.dependsOn) {
    const state = dependencies.get(dependency)
    if (state !== 'passed') {
      return refuse(
        'dependency_gate_pending',
        `Issue ${binding.issueId} waits for the completion gate of issue ${dependency}.`
      )
    }
  }
  if (snapshot.repositoryState !== 'clean') {
    return refuse(
      'repository_state',
      `The repository for issue ${binding.issueId} is ${snapshot.repositoryState}; a gate needs committed, verified work.`
    )
  }
  const result = snapshot.result
  if (result === undefined) {
    return refuse(
      'evidence_missing',
      `Issue ${binding.issueId} has no verified run result for its Task yet.`
    )
  }
  if (result.issueId !== binding.issueId || result.issueKind !== binding.issueKind) {
    return refuse('evidence_mismatch', 'The run result does not match the bound issue and kind.')
  }
  if (snapshot.issueIdentifier !== undefined && result.identifier !== snapshot.issueIdentifier) {
    return refuse('issue_context_missing', 'The issue identifier changed since the run result.')
  }
  if (
    snapshot.headSha !== undefined &&
    result.implementationSha !== undefined &&
    snapshot.headSha !== result.implementationSha
  ) {
    return refuse(
      'repository_state',
      'The observed repository head is not the implementation SHA the result names.'
    )
  }

  const mergeSha = snapshot.mergeSha ?? result.mergeSha
  const mergeDisposition = result.mergeDisposition
  if (objective.merge.authorized) {
    if (result.review.outcome !== 'approved') {
      return refuse('review_required', 'A merge needs an approving independent review.')
    }
    if (mergeSha === undefined) {
      return refuse('merge_missing', 'The objective authorizes a merge, and none was recorded.')
    }
  } else if (mergeSha !== undefined) {
    return refuse('merge_not_authorized', 'The objective does not authorize this merge.')
  } else if (mergeDisposition !== 'not_authorized') {
    return refuse(
      'merge_not_authorized',
      'Work without merge authorization must report mergeDisposition not_authorized.'
    )
  }

  const built = buildMiotsuObjectiveReceipt(objective, claim, {
    ...result,
    ...(mergeSha === undefined ? {} : { mergeSha })
  })
  if (!built.ok) {
    return { ok: false, code: built.code, message: built.message }
  }
  return {
    ok: true,
    result: { ...result, ...(mergeSha === undefined ? {} : { mergeSha }) },
    mergeDisposition:
      mergeDisposition ?? (mergeSha === undefined ? 'not_authorized' : 'not_applicable'),
    ...(result.mergeReason === undefined ? {} : { mergeReason: result.mergeReason }),
    ...(mergeSha === undefined ? {} : { mergeSha }),
    pauseForMerge: objective.merge.authorized !== true
  }
}

function refuse(code: string, message: string): MiotsuObjectiveIssueGateEvaluation {
  return { ok: false, code, message }
}

/** Every non-merge gate is checked before a merge request leaves the consumer. REQ-238. */
export function verifyMiotsuObjectiveMergePreconditions(
  objective: MiotsuObjectiveRecord,
  claim: MiotsuObjectiveClaim,
  result: NonNullable<MiotsuObjectiveIssueGateSnapshot['result']>
): { ok: true } | { ok: false; code: string; message: string } {
  if (result.review.outcome !== 'approved') {
    return { ok: false, code: 'review_required', message: 'A merge needs an approving review.' }
  }
  const preflight = buildMiotsuObjectiveReceipt(objective, claim, {
    ...result,
    mergeSha: '0'.repeat(40)
  })
  return preflight.ok
    ? { ok: true }
    : { ok: false, code: preflight.code, message: preflight.message }
}
