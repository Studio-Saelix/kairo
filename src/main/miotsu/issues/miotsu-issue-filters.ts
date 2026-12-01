import type { MiotsuCredentialError } from '../../../shared/miotsu/miotsu-credential-types'
import { isMiotsuRouteSegment } from '../../../shared/miotsu/miotsu-identity'
import { invalidRequest, isRfc3339DateTime, pageSize } from './miotsu-issue-reference'

export type MiotsuIssueListFilters = Readonly<{
  stateId?: string
  assigneeUserId?: string
  labelId?: string
  parentId?: string
  priority?: string
  createdSince?: string
  updatedSince?: string
  includeArchived?: boolean
}>

export type MiotsuIssueListOptions = Readonly<{
  project: string
  filters?: MiotsuIssueListFilters
  limit?: number
  cursor?: string
  maxPages?: number
  maxItems?: number
}>

export type MiotsuIssueSearchOptions = Readonly<{
  project: string
  query: string
  stateId?: string
  assigneeUserId?: string
  includeArchived?: boolean
  limit?: number
  cursor?: string
  maxPages?: number
  maxItems?: number
}>

export function issueListQuery(
  options: MiotsuIssueListOptions,
  limits: Readonly<{ defaultPageSize: number; maxPageSize: number }>
): QueryResult {
  const query = new URLSearchParams()
  const filters = options.filters ?? {}
  for (const [name, value] of [
    ['stateId', filters.stateId],
    ['assigneeUserId', filters.assigneeUserId],
    ['labelId', filters.labelId],
    ['parentId', filters.parentId]
  ] as const) {
    if (value === undefined) {
      continue
    }
    if (!isMiotsuRouteSegment(value)) {
      return invalidRequest(`The ${name} filter is not a valid Miotsu id.`)
    }
    query.set(name, value)
  }
  if (filters.priority !== undefined) {
    if (!/^[^\s\p{Cc}]{1,50}$/u.test(filters.priority)) {
      return invalidRequest('The priority filter is not a valid Miotsu priority.')
    }
    query.set('priority', filters.priority)
  }
  for (const [name, value] of [
    ['createdSince', filters.createdSince],
    ['updatedSince', filters.updatedSince]
  ] as const) {
    if (value === undefined) {
      continue
    }
    if (!isRfc3339DateTime(value)) {
      return invalidRequest(`The ${name} filter must be an RFC 3339 date-time with a time.`)
    }
    query.set(name, value)
  }
  if (filters.includeArchived === true) {
    query.set('includeArchived', 'true')
  }
  return withLimit(query, options.limit, limits)
}

export function issueSearchQuery(
  options: MiotsuIssueSearchOptions,
  limits: Readonly<{ defaultPageSize: number; maxPageSize: number }>
): QueryResult {
  const query = new URLSearchParams()
  const text = options.query.trim()
  if (text.length === 0 || text.length > 500 || /[\p{Cc}]/u.test(text)) {
    return invalidRequest('The search query must be 1 to 500 printable characters.')
  }
  query.set('q', text)
  if (options.stateId !== undefined) {
    if (!isMiotsuRouteSegment(options.stateId)) {
      return invalidRequest('The stateId filter is not a valid Miotsu id.')
    }
    query.set('stateId', options.stateId)
  }
  if (options.assigneeUserId !== undefined) {
    if (!isMiotsuRouteSegment(options.assigneeUserId)) {
      return invalidRequest('The assigneeUserId filter is not a valid Miotsu id.')
    }
    query.set('assigneeUserId', options.assigneeUserId)
  }
  if (options.includeArchived === true) {
    query.set('includeArchived', 'true')
  }
  return withLimit(query, options.limit, limits)
}

type QueryResult =
  | { ok: true; value: URLSearchParams; limit: number }
  | { ok: false; error: MiotsuCredentialError }

function withLimit(
  query: URLSearchParams,
  requested: number | undefined,
  limits: Readonly<{ defaultPageSize: number; maxPageSize: number }>
): QueryResult {
  const limit = pageSize(requested, limits.defaultPageSize, limits.maxPageSize)
  if (limit === null) {
    return invalidRequest('The page limit must be a positive integer.')
  }
  query.set('limit', String(limit))
  return { ok: true, value: query, limit }
}
