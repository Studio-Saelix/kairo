import type {
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunResult,
  MiotsuObjectiveEvidenceReceipt,
  MiotsuObjectiveClaim
} from '../../../shared/miotsu/miotsu-objective-types'
import {
  miotsuObjectiveAllowsPath,
  miotsuObjectiveRepositoryForIssue
} from '../../../shared/miotsu/miotsu-objective-scope'
import {
  containsSecretLike,
  containsSignedUrl,
  isHttpsUrl,
  isPositive,
  isRfc3339,
  isSha,
  miotsuReceiptId,
  refuse,
  urlNamesRepository
} from './miotsu-objective-receipt-values'

export type MiotsuReceiptRefusalCode =
  | 'issue_not_required'
  | 'issue_kind_mismatch'
  | 'repository_not_mapped'
  | 'branch_mismatch'
  | 'files_missing'
  | 'files_not_allowed'
  | 'files_limit'
  | 'criteria_missing'
  | 'criteria_unverified'
  | 'required_test_missing'
  | 'ci_required'
  | 'ci_unverified'
  | 'merge_not_authorized'
  | 'merge_review_required'
  | 'merge_check_missing'
  | 'review_unobserved'
  | 'pr_repository_mismatch'
  | 'sha_mismatch'
  | 'receipt_incomplete'
  | 'signed_url'
  | 'secret_in_receipt'
  | 'invalid_value'

export { canonicalJson } from './miotsu-objective-receipt-values'

export type MiotsuReceiptBuild =
  | { ok: true; receipt: MiotsuObjectiveEvidenceReceipt }
  | { ok: false; code: MiotsuReceiptRefusalCode; message: string }

/**
 * Builds a receipt only from evidence Kairo recorded for the pinned Run and issue, and only when it
 * matches the objective's authoritative mapping, criteria, checks and merge authorization.
 * REQ-225/REQ-229/REQ-236/REQ-238/REQ-244.
 */
export function buildMiotsuObjectiveReceipt(
  objective: MiotsuObjectiveRecord,
  claim: MiotsuObjectiveClaim,
  result: MiotsuObjectiveRunResult
): MiotsuReceiptBuild {
  const required = objective.requiredWork.find((entry) => entry.issueId === result.issueId)
  if (required === undefined) {
    return refuse('issue_not_required', `Issue ${result.issueId} is not in requiredWork.`)
  }
  if (required.issueKind !== result.issueKind) {
    return refuse(
      'issue_kind_mismatch',
      `The objective classifies issue ${result.issueId} as ${required.issueKind}.`
    )
  }
  const repository = miotsuObjectiveRepositoryForIssue(objective, result.issueId)
  if (repository === null || repository.repositoryRef !== result.repository) {
    return refuse(
      'repository_not_mapped',
      `Issue ${result.issueId} is not mapped to repository ${result.repository}.`
    )
  }
  if (result.branch !== claim.branch) {
    return refuse('branch_mismatch', 'A receipt must name the branch the claim pinned.')
  }
  if (!isRfc3339(result.completedAt)) {
    return refuse('invalid_value', 'completedAt must be an RFC 3339 date-time.')
  }
  if (containsSecretLike(result)) {
    return refuse('secret_in_receipt', 'A receipt must not carry a token or secret.')
  }
  if (containsSignedUrl(result)) {
    return refuse(
      'signed_url',
      'A receipt must not carry a signed link or unsigned attachment URL.'
    )
  }

  const changedFiles = result.changedFiles ?? []
  if (result.outcome === 'completed' && result.issueKind === 'code' && changedFiles.length === 0) {
    return refuse(
      'files_missing',
      'A completed code receipt needs the changed files Kairo recorded for this issue.'
    )
  }
  if (changedFiles.length > objective.policy.maxFilesChanged) {
    return refuse(
      'files_limit',
      `The run changed ${changedFiles.length} files; the objective allows ${objective.policy.maxFilesChanged}.`
    )
  }
  for (const file of changedFiles) {
    if (!miotsuObjectiveAllowsPath(objective, result.repository, file)) {
      return refuse('files_not_allowed', `Changed file ${file} is outside the allowed paths.`)
    }
  }

  const requiredCriteria = [
    ...(objective.acceptanceCriteria.find((entry) => entry.issueId === result.issueId)?.criteria ??
      []),
    ...objective.verification.criteria
  ]
  for (const criterion of new Set(requiredCriteria)) {
    const reported = result.criteria.find((entry) => entry.criterion === criterion)
    if (reported === undefined) {
      return refuse('criteria_missing', `The receipt does not report criterion: ${criterion}`)
    }
    if (result.outcome === 'completed' && !reported.verified) {
      return refuse('criteria_unverified', `Criterion was not verified: ${criterion}`)
    }
  }
  if (result.outcome === 'completed') {
    for (const requiredTest of objective.verification.requiredTests) {
      const reported = result.tests.find((entry) => entry.name === requiredTest)
      if (reported === undefined || reported.status !== 'passed') {
        return refuse('required_test_missing', `Required test did not pass: ${requiredTest}`)
      }
    }
  }

  const checks = result.checks ?? []
  for (const check of checks) {
    if (check.url !== undefined && !isHttpsUrl(check.url)) {
      return refuse('invalid_value', 'A recorded check URL must be HTTPS.')
    }
    if (
      check.headSha !== undefined &&
      result.implementationSha !== undefined &&
      check.headSha !== result.implementationSha
    ) {
      return refuse(
        'sha_mismatch',
        `Check ${check.name} was recorded for ${check.headSha}, not the implementation SHA.`
      )
    }
  }
  const ciRefs: string[] = []
  for (const check of checks) {
    if (check.status === 'passed' && check.url !== undefined) {
      ciRefs.push(check.url)
    }
  }
  for (const url of result.ciRefs ?? []) {
    if (!isHttpsUrl(url)) {
      return refuse('invalid_value', 'CI references must be HTTPS URLs.')
    }
    if (!ciRefs.includes(url)) {
      return refuse(
        'ci_unverified',
        `CI reference ${url} is not a passed check Kairo recorded for this run.`
      )
    }
  }
  if (result.outcome === 'completed' && objective.verification.requireCi && ciRefs.length === 0) {
    return refuse('ci_required', 'The objective requires a passed CI check, and none was recorded.')
  }

  const implementationSha = result.implementationSha
  for (const reference of result.prRefs ?? []) {
    if (
      !isHttpsUrl(reference.url) ||
      (reference.number !== undefined && !isPositive(reference.number))
    ) {
      return refuse(
        'invalid_value',
        'Pull-request references must be HTTPS URLs with a positive number.'
      )
    }
    if (!urlNamesRepository(reference.url, result.repository)) {
      return refuse(
        'pr_repository_mismatch',
        `Pull-request ${reference.url} does not belong to ${result.repository}.`
      )
    }
    if (
      reference.headSha !== undefined &&
      implementationSha !== undefined &&
      reference.headSha !== implementationSha
    ) {
      return refuse('sha_mismatch', 'The recorded pull request head is not the implementation SHA.')
    }
  }
  if (result.review.ref !== undefined && !isHttpsUrl(result.review.ref)) {
    return refuse('invalid_value', 'A review reference must be an HTTPS URL.')
  }
  if (result.outcome === 'completed' && result.review.outcome === 'none') {
    return refuse('review_unobserved', 'A completed receipt needs an observed review outcome.')
  }

  const mergeSha = result.mergeSha
  if (mergeSha !== undefined && mergeSha.length > 0) {
    if (objective.merge.authorized !== true) {
      return refuse('merge_not_authorized', 'The objective does not authorize a merge.')
    }
    if (result.review.outcome !== 'approved') {
      return refuse('merge_review_required', 'A merge needs an approving review.')
    }
    if (!isSha(mergeSha)) {
      return refuse('invalid_value', 'A merge SHA must be a hexadecimal commit id.')
    }
    for (const check of objective.merge.requiredChecks) {
      const passed = checks.some(
        (entry) =>
          entry.name === check &&
          entry.status === 'passed' &&
          (entry.headSha === undefined ||
            implementationSha === undefined ||
            entry.headSha === implementationSha)
      )
      if (!passed) {
        return refuse(
          'merge_check_missing',
          `Required merge check did not pass at the implementation SHA: ${check}`
        )
      }
    }
  }

  if (result.outcome === 'completed' && result.issueKind === 'code') {
    if ((result.prRefs ?? []).length === 0 || !isSha(implementationSha)) {
      return refuse(
        'receipt_incomplete',
        'A completed code receipt needs a pull request and an implementation SHA.'
      )
    }
    if (!isSha(mergeSha)) {
      if (result.mergeDisposition === undefined || result.mergeReason === undefined) {
        return refuse(
          'receipt_incomplete',
          'A completed code receipt needs a merge SHA or an explicit merge disposition and reason.'
        )
      }
      if (result.mergeDisposition === 'not_authorized' && objective.merge.authorized === true) {
        return refuse(
          'invalid_value',
          'The objective authorizes a merge, so not_authorized is not a valid disposition.'
        )
      }
    }
  }

  const receiptId = miotsuReceiptId(claim.executionRef, objective.revision, result)
  return {
    ok: true,
    receipt: {
      receiptId,
      objectiveId: objective.objectiveId,
      claimId: claim.claimId,
      executionRef: claim.executionRef,
      revision: objective.revision,
      graphVersion: objective.document.graphVersion,
      issueRef: { issueId: result.issueId, identifier: result.identifier },
      issueKind: result.issueKind,
      repository: result.repository,
      branch: result.branch,
      ...(result.prRefs === undefined
        ? {}
        : {
            prRefs: result.prRefs.map((entry) => ({
              url: entry.url,
              ...(entry.number === undefined ? {} : { number: entry.number })
            }))
          }),
      ...(implementationSha === undefined ? {} : { implementationSha }),
      ...(mergeSha === undefined ? {} : { mergeSha }),
      ...(result.mergeDisposition === undefined
        ? {}
        : { mergeDisposition: result.mergeDisposition }),
      ...(result.mergeReason === undefined ? {} : { mergeReason: result.mergeReason }),
      criteria: result.criteria,
      tests: result.tests,
      ciRefs,
      review: {
        outcome: result.review.outcome,
        ...(result.review.ref === undefined ? {} : { ref: result.review.ref })
      },
      limitations: result.limitations ?? [],
      completedAt: result.completedAt,
      outcome: result.outcome
    }
  }
}
