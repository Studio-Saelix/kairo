import { createHash } from 'node:crypto'
import type {
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunResult,
  MiotsuObjectiveEvidenceReceipt,
  MiotsuObjectiveClaim
} from '../../../shared/miotsu/miotsu-objective-types'
import { miotsuObjectiveRepositoryForIssue } from '../../../shared/miotsu/miotsu-objective-scope'

export type MiotsuReceiptRefusalCode =
  | 'issue_not_required'
  | 'issue_kind_mismatch'
  | 'repository_not_mapped'
  | 'branch_mismatch'
  | 'criteria_missing'
  | 'criteria_unverified'
  | 'required_test_missing'
  | 'ci_required'
  | 'merge_not_authorized'
  | 'merge_review_required'
  | 'merge_check_missing'
  | 'receipt_incomplete'
  | 'secret_in_receipt'
  | 'invalid_value'

export type MiotsuReceiptBuild =
  | { ok: true; receipt: MiotsuObjectiveEvidenceReceipt }
  | { ok: false; code: MiotsuReceiptRefusalCode; message: string }

/**
 * Builds a receipt only from what the run actually reported, and only when it matches the
 * objective's authoritative issue mapping, criteria and merge authorization. REQ-225/REQ-229/REQ-244.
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
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The checked object shape is the canonical JSON encoder input.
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

  const objectiveCriteria =
    objective.acceptanceCriteria.find((entry) => entry.issueId === result.issueId)?.criteria ?? []
  for (const criterion of objectiveCriteria) {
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
    if (objective.verification.requireCi && (result.ciRefs ?? []).length === 0) {
      return refuse('ci_required', 'The objective requires a CI reference, and none was reported.')
    }
  }

  if (result.mergeSha !== undefined && result.mergeSha.length > 0) {
    if (objective.merge.authorized !== true) {
      return refuse('merge_not_authorized', 'The objective does not authorize a merge.')
    }
    if (result.review.outcome !== 'approved') {
      return refuse('merge_review_required', 'A merge needs an approving review.')
    }
    for (const check of objective.merge.requiredChecks) {
      const passed = result.tests.some((entry) => entry.name === check && entry.status === 'passed')
      if (!passed) {
        return refuse('merge_check_missing', `Required merge check did not pass: ${check}`)
      }
    }
  }

  if (result.outcome === 'completed' && result.issueKind === 'code') {
    if ((result.prRefs ?? []).length === 0 || !isSha(result.implementationSha)) {
      return refuse(
        'receipt_incomplete',
        'A completed code receipt needs a pull request and an implementation SHA.'
      )
    }
    if (!isSha(result.mergeSha)) {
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
  if (result.prRefs !== undefined) {
    for (const reference of result.prRefs) {
      if (
        !isHttpsUrl(reference.url) ||
        (reference.number !== undefined && !isPositive(reference.number))
      ) {
        return refuse(
          'invalid_value',
          'Pull-request references must be HTTPS URLs with a positive number.'
        )
      }
    }
  }
  for (const url of result.ciRefs ?? []) {
    if (!isHttpsUrl(url)) {
      return refuse('invalid_value', 'CI references must be HTTPS URLs.')
    }
  }
  if (result.review.ref !== undefined && !isHttpsUrl(result.review.ref)) {
    return refuse('invalid_value', 'A review reference must be an HTTPS URL.')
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
      ...(result.prRefs === undefined ? {} : { prRefs: result.prRefs }),
      ...(result.implementationSha === undefined
        ? {}
        : { implementationSha: result.implementationSha }),
      ...(result.mergeSha === undefined ? {} : { mergeSha: result.mergeSha }),
      ...(result.mergeDisposition === undefined
        ? {}
        : { mergeDisposition: result.mergeDisposition }),
      ...(result.mergeReason === undefined ? {} : { mergeReason: result.mergeReason }),
      criteria: result.criteria,
      tests: result.tests,
      ciRefs: result.ciRefs ?? [],
      review: result.review,
      limitations: result.limitations ?? [],
      completedAt: result.completedAt,
      outcome: result.outcome
    }
  }
}

/** Stable across retries and restarts; a changed result is a new logical receipt. */
export function miotsuReceiptId(
  executionRef: string,
  revision: number,
  result: MiotsuObjectiveRunResult
): string {
  const digest = createHash('sha256')
    .update(executionRef)
    .update('\u0000')
    .update(String(revision))
    .update('\u0000')
    .update(canonicalJson(result))
    .digest('hex')
  return `rcpt_${digest.slice(0, 32)}`
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`
  }
  if (typeof value === 'object' && value !== null) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The checked object shape is the canonical JSON encoder input.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: canonical JSON only needs the object's own enumerable keys.
    const record = value as Record<string, unknown>
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(',')}}`
  }
  return value === undefined ? 'null' : JSON.stringify(value)
}

function containsSecretLike(value: unknown): boolean {
  if (typeof value === 'string') {
    return /sct_[A-Za-z0-9_-]{16,}/.test(value) || /^Bearer\s+\S+/i.test(value)
  }
  if (Array.isArray(value)) {
    return value.some(containsSecretLike)
  }
  if (typeof value === 'object' && value !== null) {
    return Object.values(value).some(containsSecretLike)
  }
  return false
}

function isSha(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{7,64}$/.test(value)
}

function isHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (
      url.protocol === 'https:' &&
      url.username === '' &&
      url.password === '' &&
      value.length <= 2000
    )
  } catch {
    return false
  }
}

function isRfc3339(value: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    !Number.isNaN(Date.parse(value))
  )
}

function isPositive(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0
}

function refuse(code: MiotsuReceiptRefusalCode, message: string): MiotsuReceiptBuild {
  return { ok: false, code, message }
}
