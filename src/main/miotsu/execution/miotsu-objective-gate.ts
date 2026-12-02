import type {
  MiotsuObjectiveClaim,
  MiotsuObjectiveIssueBinding,
  MiotsuObjectiveIssueGateEvaluation,
  MiotsuObjectiveIssueGateSnapshot,
  MiotsuObjectiveRecord
} from '../../../shared/miotsu/miotsu-objective-types'
import { deriveObjectiveRunResult } from './miotsu-objective-evidence'
import { buildMiotsuObjectiveReceipt } from './miotsu-objective-receipt'
import { isSha, urlNamesRepository } from './miotsu-objective-receipt-values'

/**
 * Evaluates one issue's completion gate from evidence Kairo observed independently of the worker.
 * A worker's success message is never an input. REQ-229/REQ-236/REQ-237/REQ-238/REQ-243.
 */
export function evaluateMiotsuObjectiveIssueGate(input: {
  objective: MiotsuObjectiveRecord
  claim: MiotsuObjectiveClaim
  binding: MiotsuObjectiveIssueBinding
  dependencies: ReadonlyMap<number, 'pending' | 'passed' | 'failed'>
  snapshot: MiotsuObjectiveIssueGateSnapshot
  /** Preflight: every non-merge precondition holds and the merge has not happened yet. */
  allowMissingMerge?: boolean
}): MiotsuObjectiveIssueGateEvaluation {
  const { objective, claim, binding, dependencies, snapshot } = input
  if (snapshot.observationError !== undefined) {
    return refuse(snapshot.observationCode ?? 'evidence_missing', snapshot.observationError)
  }
  if (snapshot.evidence === undefined) {
    return refuse(
      'evidence_missing',
      `No independent observation exists for issue ${binding.issueId}; a worker report is not evidence.`
    )
  }
  const evidence = snapshot.evidence
  if (!snapshot.issuePresent || !evidence.issue.present) {
    return refuse(
      'issue_context_missing',
      `Issue ${binding.issueId} is no longer readable in Miotsu.`
    )
  }
  if (evidence.issue.state === 'canceled') {
    return refuse(
      'issue_cancelled',
      `Issue ${binding.issueId} was cancelled in Miotsu and can never complete.`
    )
  }
  if (
    snapshot.issueIdentifier !== undefined &&
    evidence.issue.identifier !== snapshot.issueIdentifier
  ) {
    return refuse('issue_context_missing', 'The issue identifier changed since the run started.')
  }
  const pinnedIdentifier = objective.document.nodes.find(
    (node) => node.issueId === binding.issueId
  )?.identifier
  if (pinnedIdentifier !== undefined && evidence.issue.identifier !== pinnedIdentifier) {
    return refuse(
      'issue_context_missing',
      `Miotsu reported issue ${evidence.issue.identifier ?? 'unknown'}, not the pinned ${pinnedIdentifier}.`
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
  if (snapshot.repositoryState !== 'clean' || evidence.repository.state !== 'clean') {
    return refuse(
      'repository_state',
      `The repository for issue ${binding.issueId} is not clean; a gate needs committed work.`
    )
  }
  if (evidence.repository.baseBranch !== binding.baseBranch) {
    return refuse(
      'repository_state',
      `The observed base branch is ${evidence.repository.baseBranch}, not the pinned ${binding.baseBranch}.`
    )
  }
  const implementation = evidence.implementation
  if (implementation !== undefined) {
    if (implementation.branch !== claim.branch) {
      return refuse(
        'branch_mismatch',
        `The implementation branch is ${implementation.branch}, not the claimed ${claim.branch}.`
      )
    }
    const observedHead = evidence.repository.headSha ?? snapshot.headSha
    if (observedHead !== undefined && observedHead !== implementation.headSha) {
      return refuse(
        'repository_state',
        'The observed repository head is not the implementation head the evidence names.'
      )
    }
    if (
      implementation.headSha !== evidence.repository.headSha &&
      evidence.repository.headSha !== undefined
    ) {
      return refuse(
        'repository_state',
        'The implementation head is not the observed repository head.'
      )
    }
  }

  if (binding.issueKind === 'code') {
    const pullRequest = implementation?.prRefs.find(
      (reference) =>
        reference.headSha === implementation.headSha &&
        urlNamesRepository(reference.url, binding.repository)
    )
    if (pullRequest === undefined) {
      return refuse(
        'repository_state',
        'No pull request at the observed head belongs to the bound repository.'
      )
    }
    if (pullRequest.state === 'closed') {
      return refuse(
        'repository_state',
        `The pull request at the observed head is closed, not open for this gate.`
      )
    }
    if (evidence.review.ref === undefined || evidence.review.ref.length === 0) {
      return refuse(
        'review_required',
        'An independent review must name the provider observation it came from.'
      )
    }
    if (evidence.tests.length === 0) {
      return refuse('required_test_missing', 'No test was executed for this code issue.')
    }
  }

  const derived = deriveObjectiveRunResult(objective, binding, evidence, claim.branch)
  if (!derived.ok) {
    return refuse(derived.code, derived.message)
  }
  const result = derived.result
  if (result.outcome !== 'completed') {
    return refuse('outcome_incomplete', 'Observed work did not complete successfully.')
  }

  if (result.review.outcome !== 'approved') {
    return refuse('review_required', 'The independent review did not approve this work.')
  }
  const blocking = evidence.review.findings.filter(
    (finding) =>
      finding.severity === 'blocking' &&
      finding.status !== 'resolved' &&
      !(
        finding.acceptedBy === objective.principalId &&
        (finding.acceptedReason ?? '').trim().length > 0
      )
  )
  if (blocking.length > 0) {
    return refuse(
      'review_findings_open',
      `The independent review left blocking findings unresolved: ${blocking.map((finding) => finding.id).join(', ')}.`
    )
  }
  // Prose is never an approval: the reviewer must record the machine-readable findings array.
  if (!evidence.review.findingsRecorded) {
    return refuse(
      'review_unrecorded',
      'The independent review did not record a structured findings array, so its approval cannot be trusted.'
    )
  }

  for (const requiredTest of objective.verification.requiredTests) {
    const observed = evidence.tests.find((test) => test.command === requiredTest)
    if (observed === undefined || observed.status !== 'passed') {
      return refuse('required_test_missing', `Required test did not pass: ${requiredTest}`)
    }
    if (
      observed.headSha !== undefined &&
      implementation !== undefined &&
      observed.headSha !== implementation.headSha
    ) {
      return refuse(
        'sha_mismatch',
        `Required test ${requiredTest} ran at ${observed.headSha}, not the implementation head.`
      )
    }
  }
  if (evidence.tests.some((test) => test.status === 'failed')) {
    return refuse('required_test_missing', 'A recorded test or quality command failed.')
  }
  if (evidence.checks.some((check) => check.status === 'failed')) {
    return refuse('ci_unverified', 'A recorded CI check failed.')
  }
  const pinnedHead = implementation?.headSha ?? snapshot.headSha
  for (const check of evidence.checks) {
    if (pinnedHead === undefined || check.headSha !== pinnedHead) {
      return refuse(
        'sha_mismatch',
        `Check ${check.name} was recorded for ${check.headSha ?? 'no head'}, not the pinned head.`
      )
    }
  }
  const requiredChecks = new Set(objective.merge.requiredChecks)
  for (const name of requiredChecks) {
    const passed = evidence.checks.some(
      (check) =>
        check.name === name &&
        check.status === 'passed' &&
        pinnedHead !== undefined &&
        check.headSha === pinnedHead
    )
    if (!passed) {
      return refuse(
        'ci_unverified',
        `Required check did not pass at the implementation head: ${name}`
      )
    }
  }
  if (objective.verification.requireCi) {
    const passed = evidence.checks.some(
      (check) =>
        check.status === 'passed' &&
        check.url !== undefined &&
        pinnedHead !== undefined &&
        check.headSha === pinnedHead
    )
    if (!passed) {
      return refuse('ci_required', 'The objective requires a passed CI check at the head.')
    }
  }

  const requiredCriteria = [
    ...(objective.acceptanceCriteria.find((entry) => entry.issueId === binding.issueId)?.criteria ??
      []),
    ...objective.verification.criteria
  ]
  for (const criterion of new Set(requiredCriteria)) {
    const reported = evidence.criteria.find((entry) => entry.criterion === criterion)
    if (reported === undefined) {
      return refuse('criteria_missing', `The evidence does not report criterion: ${criterion}`)
    }
    if (!reported.verified) {
      return refuse('criteria_unverified', `Criterion was not verified: ${criterion}`)
    }
  }

  const merge = evidence.merge
  if (binding.issueKind !== 'code') {
    if (merge !== undefined) {
      return refuse('merge_not_authorized', 'Non-code work completes without a merge artifact.')
    }
  } else if (objective.merge.authorized) {
    if (merge === undefined) {
      if (input.allowMissingMerge !== true) {
        return refuse('merge_missing', 'The objective authorizes a merge, and none was recorded.')
      }
    } else {
      if (!isSha(merge.mergeSha)) {
        return refuse('invalid_value', 'The recorded merge is not a commit id.')
      }
      if (merge.targetBranch !== binding.baseBranch) {
        return refuse(
          'merge_target_mismatch',
          `The merge targeted ${merge.targetBranch}, not the pinned ${binding.baseBranch}.`
        )
      }
      if (merge.method !== objective.merge.method) {
        return refuse(
          'merge_method_mismatch',
          'The merge method differs from the objective policy.'
        )
      }
    }
  } else if (merge !== undefined) {
    return refuse('merge_not_authorized', 'The objective does not authorize this merge.')
  }

  if (input.allowMissingMerge === true) {
    return {
      ok: true,
      result,
      mergeDisposition: result.mergeDisposition ?? 'not_applicable',
      pauseForMerge: false
    }
  }
  const built = buildMiotsuObjectiveReceipt(objective, claim, result)
  if (!built.ok) {
    return { ok: false, code: built.code, message: built.message }
  }
  return {
    ok: true,
    result,
    mergeDisposition:
      result.mergeDisposition ?? (merge === undefined ? 'not_authorized' : 'not_applicable'),
    ...(result.mergeReason === undefined ? {} : { mergeReason: result.mergeReason }),
    ...(merge === undefined ? {} : { mergeSha: merge.mergeSha }),
    pauseForMerge: objective.merge.authorized !== true && binding.issueKind === 'code'
  }
}

function refuse(code: string, message: string): MiotsuObjectiveIssueGateEvaluation {
  return { ok: false, code, message }
}
