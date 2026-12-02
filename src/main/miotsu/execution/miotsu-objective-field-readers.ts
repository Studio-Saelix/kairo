import type {
  MiotsuObjectiveIssueKind,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRepository
} from '../../../shared/miotsu/miotsu-objective-types'
import {
  boundedText,
  nonNegativeInteger,
  optionalBoundedText,
  optionalHttpsUrl,
  optionalStringArray,
  positiveInteger,
  stringArray,
  textIn,
  timestamp,
  isRecord
} from './miotsu-objective-model-values'

const REQUESTED_TARGETS: ReadonlySet<string> = new Set(['any', 'interactive', 'ci'])
const ISSUE_KINDS: ReadonlySet<string> = new Set(['code', 'non_code'])

export function readGraphVersion(value: unknown): string | null {
  if (!isRecord(value) || value.schemaVersion !== 1) {
    return null
  }
  return boundedText(value.graphVersion, 200)
}

export function readRequestedTarget(value: unknown): 'any' | 'interactive' | 'ci' | null {
  if (!isRecord(value)) {
    return null
  }
  return textIn<'any' | 'interactive' | 'ci'>(value.requested, REQUESTED_TARGETS)
}

export function readRequiredWork(value: unknown): MiotsuObjectiveRecord['requiredWork'] | null {
  if (!Array.isArray(value) || value.length === 0) {
    return null
  }
  const entries: { issueId: number; issueKind: MiotsuObjectiveIssueKind }[] = []
  for (const item of value) {
    if (!isRecord(item)) {
      return null
    }
    const issueId = nonNegativeInteger(item.issueId)
    const issueKind =
      item.issueKind === undefined
        ? 'code'
        : textIn<MiotsuObjectiveIssueKind>(item.issueKind, ISSUE_KINDS)
    if (issueId === null || issueKind === null) {
      return null
    }
    entries.push({ issueId, issueKind })
  }
  return entries
}

export function readAcceptanceCriteria(
  value: unknown
): MiotsuObjectiveRecord['acceptanceCriteria'] | null {
  if (!Array.isArray(value)) {
    return null
  }
  const entries: { issueId: number; criteria: readonly string[] }[] = []
  for (const item of value) {
    if (!isRecord(item) || !Array.isArray(item.criteria)) {
      return null
    }
    const issueId = nonNegativeInteger(item.issueId)
    if (issueId === null) {
      return null
    }
    const criteria: string[] = []
    for (const criterion of item.criteria) {
      const text = boundedText(criterion, 2000)
      if (text === null) {
        return null
      }
      criteria.push(text)
    }
    if (criteria.length === 0) {
      return null
    }
    entries.push({ issueId, criteria })
  }
  return entries
}

export function readApprovedPrerequisites(
  value: unknown
): MiotsuObjectiveRecord['approvedPrerequisites'] | null {
  if (!Array.isArray(value)) {
    return null
  }
  const entries: { issueId: number; approvedBy: string; approvedAt: string }[] = []
  for (const item of value) {
    if (!isRecord(item)) {
      return null
    }
    const issueId = nonNegativeInteger(item.issueId)
    const approvedBy = boundedText(item.approvedBy, 200)
    const approvedAt = timestamp(item.approvedAt)
    if (issueId === null || approvedBy === null || approvedAt === null) {
      return null
    }
    entries.push({ issueId, approvedBy, approvedAt })
  }
  return entries
}

export function readRepositories(value: unknown): readonly MiotsuObjectiveRepository[] | null {
  if (!Array.isArray(value) || value.length === 0) {
    return null
  }
  const repositories: MiotsuObjectiveRepository[] = []
  for (const item of value) {
    if (!isRecord(item) || !Array.isArray(item.issueIds)) {
      return null
    }
    const repositoryRef = boundedText(item.repositoryRef, 300)
    const baseBranch = boundedText(item.baseBranch, 200)
    const provider = optionalBoundedText(item.provider, 50)
    const webUrl = optionalHttpsUrl(item.webUrl)
    const allowedPaths = optionalStringArray(item.allowedPaths, 500, 1)
    if (
      repositoryRef === null ||
      baseBranch === null ||
      provider === undefined ||
      webUrl === undefined ||
      allowedPaths === undefined
    ) {
      return null
    }
    const issueIds: number[] = []
    for (const issueId of item.issueIds) {
      const parsed = nonNegativeInteger(issueId)
      if (parsed === null) {
        return null
      }
      issueIds.push(parsed)
    }
    if (issueIds.length === 0) {
      return null
    }
    repositories.push({
      repositoryRef,
      baseBranch,
      issueIds,
      ...(provider === null ? {} : { provider }),
      ...(webUrl === null ? {} : { webUrl }),
      ...(allowedPaths === null ? {} : { allowedPaths })
    })
  }
  return repositories
}

export function readPolicy(value: unknown): MiotsuObjectiveRecord['policy'] | null {
  if (!isRecord(value)) {
    return null
  }
  const repositoryScope = value.repositoryScope
  const maxConcurrentIssues = positiveInteger(value.maxConcurrentIssues)
  const maxFilesChanged = positiveInteger(value.maxFilesChanged)
  if (
    (repositoryScope !== 'single' && repositoryScope !== 'listed') ||
    value.allowAdditionalRepositories !== false ||
    maxConcurrentIssues === null ||
    maxFilesChanged === null
  ) {
    return null
  }
  return {
    repositoryScope,
    allowAdditionalRepositories: false,
    maxConcurrentIssues,
    maxFilesChanged
  }
}

export function readVerification(value: unknown): MiotsuObjectiveRecord['verification'] | null {
  if (!isRecord(value)) {
    return null
  }
  const criteria = stringArray(value.criteria, 2000, 1)
  const requiredTests = stringArray(value.requiredTests, 500, 0)
  if (criteria === null || requiredTests === null || typeof value.requireCi !== 'boolean') {
    return null
  }
  return { criteria, requiredTests, requireCi: value.requireCi }
}

export function readMerge(value: unknown): MiotsuObjectiveRecord['merge'] | null {
  if (!isRecord(value)) {
    return null
  }
  const method = value.method
  const requiredChecks = stringArray(value.requiredChecks, 500, 0)
  if (
    (method !== 'merge' && method !== 'squash' && method !== 'rebase') ||
    typeof value.authorized !== 'boolean' ||
    value.requireReview !== true ||
    requiredChecks === null
  ) {
    return null
  }
  return { authorized: value.authorized, method, requiredChecks, requireReview: true }
}

export function readConstraints(value: unknown): MiotsuObjectiveRecord['constraints'] | null {
  if (!isRecord(value)) {
    return null
  }
  const maxConcurrentWorkers = positiveInteger(value.maxConcurrentWorkers)
  const workerClass = value.workerClass
  const modelClass = value.modelClass
  const timeoutSeconds = positiveInteger(value.timeoutSeconds)
  if (
    maxConcurrentWorkers === null ||
    (workerClass !== 'agent' && workerClass !== 'human') ||
    (modelClass !== 'economy' && modelClass !== 'standard' && modelClass !== 'frontier') ||
    timeoutSeconds === null
  ) {
    return null
  }
  return { maxConcurrentWorkers, workerClass, modelClass, timeoutSeconds }
}
