import type {
  MiotsuObjectiveEvidenceCriterion,
  MiotsuObjectiveIssueBinding,
  MiotsuObjectiveObservedEvidence,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunResult
} from '../../../shared/miotsu/miotsu-objective-types'
import { isRfc3339, isSha } from './miotsu-objective-receipt-values'

export type MiotsuEvidenceResult =
  | { ok: true; result: MiotsuObjectiveRunResult }
  | { ok: false; code: string; message: string }

/**
 * Converts facts Kairo observed into the run result a receipt is built from. It never reads a
 * worker's message, so an unobserved claim cannot become a result.
 */
export function deriveObjectiveRunResult(
  objective: MiotsuObjectiveRecord,
  binding: MiotsuObjectiveIssueBinding,
  evidence: MiotsuObjectiveObservedEvidence,
  branch: string
): MiotsuEvidenceResult {
  if (!isRfc3339(evidence.observedAt)) {
    return refuse('invalid_value', 'Observed evidence must carry an RFC 3339 observation time.')
  }
  const implementation = evidence.implementation
  if (binding.issueKind === 'code') {
    if (implementation === undefined) {
      return refuse(
        'evidence_missing',
        `No implementation pull request and head were observed for issue ${binding.issueId}.`
      )
    }
    if (!isSha(implementation.headSha)) {
      return refuse('invalid_value', 'The observed implementation head is not a commit id.')
    }
    if (implementation.branch.length === 0) {
      return refuse('invalid_value', 'The observed implementation branch is empty.')
    }
  }
  const reviewOutcome =
    evidence.review.verdict === 'approve' ||
    evidence.review.verdict === 'approved-with-findings-resolved'
      ? 'approved'
      : evidence.review.verdict === 'changes_requested'
        ? 'changes_requested'
        : 'none'
  const failed =
    evidence.tests.some((test) => test.status === 'failed') ||
    evidence.checks.some((check) => check.status === 'failed') ||
    reviewOutcome !== 'approved'
  const mergeDisposition = evidence.merge
    ? undefined
    : objective.merge.authorized
      ? undefined
      : binding.issueKind === 'non_code'
        ? 'not_required'
        : 'not_authorized'
  const criteria = normalizeCriteria(evidence.criteria)
  const tests = evidence.tests.map((test) => ({
    name: test.command,
    status: test.status,
    ...(test.outputRef === undefined ? {} : { ref: test.outputRef })
  }))
  return {
    ok: true,
    result: {
      issueId: binding.issueId,
      identifier: evidence.issue.identifier ?? String(binding.issueId),
      issueKind: binding.issueKind,
      repository: binding.repository,
      branch,
      changedFiles: evidence.implementation?.changedFiles ?? [],
      ...(evidence.implementation === undefined
        ? {}
        : {
            prRefs: evidence.implementation.prRefs.map((entry) => ({
              url: entry.url,
              ...(entry.number === undefined ? {} : { number: entry.number }),
              ...(entry.headSha === undefined ? {} : { headSha: entry.headSha })
            })),
            implementationSha: evidence.implementation.headSha
          }),
      ...(evidence.merge === undefined ? {} : { mergeSha: evidence.merge.mergeSha }),
      ...(mergeDisposition === undefined
        ? {}
        : {
            mergeDisposition,
            mergeReason:
              mergeDisposition === 'not_authorized'
                ? 'The objective does not authorize a merge.'
                : 'The objective does not require a merge for this issue.'
          }),
      criteria,
      tests,
      checks: evidence.checks.map((check) => ({ ...check })),
      ciRefs: [
        ...new Set(
          evidence.checks.flatMap((check) =>
            check.status === 'passed' && check.url !== undefined ? [check.url] : []
          )
        )
      ],
      review: {
        outcome: reviewOutcome,
        ...(evidence.review.ref === undefined ? {} : { ref: evidence.review.ref })
      },
      limitations: [...evidence.limitations],
      completedAt: evidence.observedAt,
      outcome: failed ? 'failed' : 'completed'
    }
  }
}

function normalizeCriteria(
  criteria: readonly MiotsuObjectiveEvidenceCriterion[]
): MiotsuObjectiveEvidenceCriterion[] {
  return criteria.map((criterion) => ({
    criterion: criterion.criterion,
    verified: criterion.verified,
    ...(criterion.note === undefined ? {} : { note: criterion.note })
  }))
}

function refuse(code: string, message: string): MiotsuEvidenceResult {
  return { ok: false, code, message }
}
