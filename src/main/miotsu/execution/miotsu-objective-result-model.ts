import type { MiotsuObjectiveRunResult } from '../../../shared/miotsu/miotsu-objective-types'
import {
  boundedText,
  isRecord,
  nonNegativeInteger,
  optionalBoundedText,
  optionalStringArray,
  positiveInteger,
  textIn,
  timestamp
} from './miotsu-objective-model-values'

const ISSUE_KINDS: ReadonlySet<string> = new Set(['code', 'non_code'])

export function parseMiotsuObjectiveRunResult(value: unknown): MiotsuObjectiveRunResult | null {
  if (!isRecord(value)) {
    return null
  }
  const issueId = nonNegativeInteger(value.issueId)
  const identifier = boundedText(value.identifier, 100)
  const issueKind = textIn<MiotsuObjectiveRunResult['issueKind']>(value.issueKind, ISSUE_KINDS)
  const repository = boundedText(value.repository, 300)
  const branch = boundedText(value.branch, 300)
  const completedAt = timestamp(value.completedAt)
  const outcome = textIn<MiotsuObjectiveRunResult['outcome']>(
    value.outcome,
    new Set(['completed', 'failed', 'cancelled', 'partial'])
  )
  const criteria = readResultCriteria(value.criteria)
  const tests = readResultTests(value.tests)
  const review = readResultReview(value.review)
  const prRefs = readPrRefs(value.prRefs)
  const ciRefs = readOptionalHttpsUrls(value.ciRefs)
  const limitations = optionalStringArray(value.limitations, 2000, 0)
  const changedFiles = optionalStringArray(value.changedFiles, 500, 0)
  const checks = readResultChecks(value.checks)
  const implementationSha = optionalSha(value.implementationSha)
  const mergeSha = optionalSha(value.mergeSha)
  const mergeDisposition = optionalMergeDisposition(value.mergeDisposition)
  const mergeReason = optionalBoundedText(value.mergeReason, 2000)
  if (
    issueId === null ||
    identifier === null ||
    issueKind === null ||
    repository === null ||
    branch === null ||
    completedAt === null ||
    outcome === null ||
    criteria === null ||
    tests === null ||
    review === null ||
    prRefs === undefined ||
    ciRefs === undefined ||
    limitations === undefined ||
    changedFiles === undefined ||
    checks === undefined ||
    implementationSha === undefined ||
    mergeSha === undefined ||
    mergeDisposition === undefined ||
    mergeReason === undefined
  ) {
    return null
  }
  return {
    issueId,
    identifier,
    issueKind,
    repository,
    branch,
    criteria,
    tests,
    review,
    completedAt,
    outcome,
    ...(prRefs === null ? {} : { prRefs }),
    ...(ciRefs === null ? {} : { ciRefs }),
    ...(limitations === null ? {} : { limitations }),
    ...(changedFiles === null ? {} : { changedFiles }),
    ...(checks === null ? {} : { checks }),
    ...(implementationSha === null ? {} : { implementationSha }),
    ...(mergeSha === null ? {} : { mergeSha }),
    ...(mergeDisposition === null ? {} : { mergeDisposition }),
    ...(mergeReason === null ? {} : { mergeReason })
  }
}

function readResultCriteria(value: unknown): MiotsuObjectiveRunResult['criteria'] | null {
  if (!Array.isArray(value)) {
    return null
  }
  const criteria: { criterion: string; verified: boolean; note?: string }[] = []
  for (const item of value) {
    if (!isRecord(item)) {
      return null
    }
    const criterion = boundedText(item.criterion, 2000)
    const note = optionalBoundedText(item.note, 2000)
    if (criterion === null || typeof item.verified !== 'boolean' || note === undefined) {
      return null
    }
    criteria.push({
      criterion,
      verified: item.verified,
      ...(note === null ? {} : { note })
    })
  }
  return criteria
}

function readResultTests(value: unknown): MiotsuObjectiveRunResult['tests'] | null {
  if (!Array.isArray(value)) {
    return null
  }
  const tests: { name: string; status: 'passed' | 'failed' | 'skipped'; ref?: string }[] = []
  for (const item of value) {
    if (!isRecord(item)) {
      return null
    }
    const name = boundedText(item.name, 500)
    const status = textIn<'passed' | 'failed' | 'skipped'>(
      item.status,
      new Set(['passed', 'failed', 'skipped'])
    )
    const ref = optionalBoundedText(item.ref, 2000)
    if (name === null || status === null || ref === undefined) {
      return null
    }
    tests.push({
      name,
      status,
      ...(ref === null ? {} : { ref })
    })
  }
  return tests
}

function readResultReview(value: unknown): MiotsuObjectiveRunResult['review'] | null {
  if (!isRecord(value)) {
    return null
  }
  const outcome = textIn<'approved' | 'changes_requested' | 'none'>(
    value.outcome,
    new Set(['approved', 'changes_requested', 'none'])
  )
  const ref = optionalBoundedText(value.ref, 2000)
  if (outcome === null || ref === undefined || (ref !== null && !isHttpsUrl(ref))) {
    return null
  }
  return {
    outcome,
    ...(ref === null ? {} : { ref })
  }
}

function readPrRefs(
  value: unknown
): readonly Readonly<{ url: string; number?: number; headSha?: string }>[] | null | undefined {
  if (value === undefined || value === null) {
    return null
  }
  if (!Array.isArray(value)) {
    return undefined
  }
  const refs: { url: string; number?: number; headSha?: string }[] = []
  for (const item of value) {
    if (!isRecord(item)) {
      return undefined
    }
    const url = boundedText(item.url, 2000)
    const number = item.number === undefined ? null : positiveInteger(item.number)
    const headSha = optionalSha(item.headSha)
    if (url === null || !isHttpsUrl(url) || number === undefined || headSha === undefined) {
      return undefined
    }
    refs.push({
      url,
      ...(number === null ? {} : { number }),
      ...(headSha === null ? {} : { headSha })
    })
  }
  return refs
}

function readResultChecks(value: unknown): MiotsuObjectiveRunResult['checks'] | null | undefined {
  if (value === undefined || value === null) {
    return null
  }
  if (!Array.isArray(value)) {
    return undefined
  }
  const checks: {
    name: string
    status: 'passed' | 'failed' | 'skipped'
    headSha?: string
    url?: string
  }[] = []
  for (const item of value) {
    if (!isRecord(item)) {
      return undefined
    }
    const name = boundedText(item.name, 500)
    const status = textIn<'passed' | 'failed' | 'skipped'>(
      item.status,
      new Set(['passed', 'failed', 'skipped'])
    )
    const headSha = optionalSha(item.headSha)
    const url = optionalBoundedText(item.url, 2000)
    if (
      name === null ||
      status === null ||
      headSha === undefined ||
      url === undefined ||
      (url !== null && !isHttpsUrl(url))
    ) {
      return undefined
    }
    checks.push({
      name,
      status,
      ...(headSha === null ? {} : { headSha }),
      ...(url === null ? {} : { url })
    })
  }
  return checks
}

function optionalSha(value: unknown): string | null | undefined {
  if (value === undefined || value === null) {
    return null
  }
  return typeof value === 'string' && /^[0-9a-f]{7,64}$/.test(value) ? value : undefined
}

function readOptionalHttpsUrls(value: unknown): string[] | null | undefined {
  if (value === undefined || value === null) {
    return null
  }
  if (!Array.isArray(value)) {
    return undefined
  }
  const urls: string[] = []
  for (const entry of value) {
    const url = boundedText(entry, 2000)
    if (url === null || !isHttpsUrl(url)) {
      return undefined
    }
    urls.push(url)
  }
  return urls
}

function isHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.username === '' && url.password === ''
  } catch {
    return false
  }
}

function optionalMergeDisposition(
  value: unknown
): 'not_required' | 'not_authorized' | 'not_applicable' | null | undefined {
  if (value === undefined || value === null) {
    return null
  }
  return value === 'not_required' || value === 'not_authorized' || value === 'not_applicable'
    ? value
    : undefined
}
