import type {
  MiotsuComment,
  MiotsuIssue,
  MiotsuIssueReadResult,
  MiotsuPage,
  MiotsuProjectCatalog
} from '../../../shared/miotsu/miotsu-issue-types'
import { parseMiotsuComment, type MiotsuCommentModelContext } from './miotsu-comment-model'
import { parseMiotsuIssue } from './miotsu-issue-model'
import { parseMiotsuProject } from './miotsu-project-model'
import {
  invalidRequest,
  invalidResponse,
  isRfc3339DateTime,
  miotsuConnectionAdvertises,
  missingCapability,
  pageSize,
  parseMiotsuIssueReference,
  requestMiotsuJson,
  type MiotsuReaderAccess,
  type MiotsuRequestCounter
} from './miotsu-issue-reference'
import {
  issueListQuery,
  issueSearchQuery,
  type MiotsuIssueListOptions,
  type MiotsuIssueSearchOptions
} from './miotsu-issue-filters'
import { scanPages } from './miotsu-page-scan'
import { isMiotsuRouteSegment } from '../../../shared/miotsu/miotsu-identity'

export type {
  MiotsuIssueListFilters,
  MiotsuIssueListOptions,
  MiotsuIssueSearchOptions
} from './miotsu-issue-filters'
export { miotsuConnectionAdvertises, parseMiotsuIssueReference } from './miotsu-issue-reference'
export { MiotsuRequestCounter, type MiotsuReaderAccess } from './miotsu-issue-reference'

export type MiotsuCommentListOptions = Readonly<{
  createdSince?: string
  limit?: number
  cursor?: string
  maxPages?: number
  maxItems?: number
}>

export async function readMiotsuIssue(
  access: MiotsuReaderAccess,
  reference: string,
  counter?: MiotsuRequestCounter
): Promise<MiotsuIssueReadResult<MiotsuIssue>> {
  if (!miotsuConnectionAdvertises(access.connection, 'issues.read')) {
    return missingCapability('issues.read')
  }
  const parsed = parseMiotsuIssueReference(reference)
  if (parsed === null) {
    return invalidRequest(
      'Issue must be a durable id from the alphanumeric/dot/dash set, or an identifier such as MKT-42.'
    )
  }
  const path =
    parsed.kind === 'id'
      ? `/issues/${encodeURIComponent(parsed.id)}`
      : `/projects/${encodeURIComponent(parsed.projectKey)}/issues/${parsed.sequenceNumber}`
  const response = await requestMiotsuJson(access, path, counter)
  if (!response.ok) {
    return response
  }
  const issue = parseMiotsuIssue(response.json, { manifest: access.connection.manifest })
  return issue === null
    ? invalidResponse('The Miotsu API did not return an issue read model Kairo can render.')
    : { ok: true, value: issue }
}

export async function listMiotsuIssues(
  access: MiotsuReaderAccess,
  options: MiotsuIssueListOptions,
  counter?: MiotsuRequestCounter
): Promise<MiotsuIssueReadResult<MiotsuPage<MiotsuIssue>>> {
  if (!miotsuConnectionAdvertises(access.connection, 'issues.list')) {
    return missingCapability('issues.list')
  }
  if (!isMiotsuRouteSegment(options.project)) {
    return invalidRequest('The project route reference is not a valid Miotsu projectRef.')
  }
  const query = issueListQuery(options, access.connection.manifest.limits)
  if (!query.ok) {
    return query
  }
  return scanPages(access, `/projects/${encodeURIComponent(options.project)}/issues`, {
    query: query.value,
    ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
    limit: query.limit,
    ...(options.maxPages === undefined ? {} : { maxPages: options.maxPages }),
    ...(options.maxItems === undefined ? {} : { maxItems: options.maxItems }),
    ...(counter === undefined ? {} : { counter }),
    parse: (value) => parseMiotsuIssue(value, { manifest: access.connection.manifest })
  })
}

export async function searchMiotsuIssues(
  access: MiotsuReaderAccess,
  options: MiotsuIssueSearchOptions,
  counter?: MiotsuRequestCounter
): Promise<MiotsuIssueReadResult<MiotsuPage<MiotsuIssue>>> {
  if (!miotsuConnectionAdvertises(access.connection, 'issues.search')) {
    return missingCapability('issues.search')
  }
  if (!isMiotsuRouteSegment(options.project)) {
    return invalidRequest('The project route reference is not a valid Miotsu projectRef.')
  }
  const query = issueSearchQuery(options, access.connection.manifest.limits)
  if (!query.ok) {
    return query
  }
  return scanPages(access, `/projects/${encodeURIComponent(options.project)}/issues/search`, {
    query: query.value,
    ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
    limit: query.limit,
    ...(options.maxPages === undefined ? {} : { maxPages: options.maxPages }),
    ...(options.maxItems === undefined ? {} : { maxItems: options.maxItems }),
    ...(counter === undefined ? {} : { counter }),
    parse: (value) => parseMiotsuIssue(value, { manifest: access.connection.manifest })
  })
}

export async function listMiotsuComments(
  access: MiotsuReaderAccess,
  issueReference: string,
  options: MiotsuCommentListOptions = {},
  counter?: MiotsuRequestCounter
): Promise<MiotsuIssueReadResult<MiotsuPage<MiotsuComment>>> {
  if (!miotsuConnectionAdvertises(access.connection, 'comments.read')) {
    return missingCapability('comments.read')
  }
  const parsed = parseMiotsuIssueReference(issueReference)
  if (parsed === null) {
    return invalidRequest('Issue must be a durable id or an identifier such as MKT-42.')
  }
  let issueId: string
  let issueIdentity: MiotsuCommentModelContext['issue'] = {
    webUrl: null,
    identifier: '',
    projectRef: null,
    projectKey: null
  }
  if (parsed.kind === 'id') {
    issueId = parsed.id
  } else {
    const issue = await readMiotsuIssue(access, issueReference, counter)
    if (!issue.ok) {
      return issue
    }
    issueId = issue.value.id
    issueIdentity = {
      webUrl: issue.value.webUrl,
      identifier: issue.value.identifier,
      projectRef: issue.value.projectRef,
      projectKey: issue.value.projectKey
    }
  }
  const query = new URLSearchParams()
  if (options.createdSince !== undefined) {
    if (!isRfc3339DateTime(options.createdSince)) {
      return invalidRequest('--since must be an RFC 3339 date-time with a time, not a date alone.')
    }
    query.set('createdSince', options.createdSince)
  }
  const limit = pageSize(
    options.limit,
    access.connection.manifest.limits.defaultPageSize,
    access.connection.manifest.limits.maxPageSize
  )
  if (limit === null) {
    return invalidRequest('The page limit is invalid.')
  }
  query.set('limit', String(limit))
  return scanPages(access, `/issues/${encodeURIComponent(issueId)}/comments`, {
    query,
    ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
    limit,
    ...(options.maxPages === undefined ? {} : { maxPages: options.maxPages }),
    ...(options.maxItems === undefined ? {} : { maxItems: options.maxItems }),
    ...(counter === undefined ? {} : { counter }),
    parse: (value) =>
      parseMiotsuComment(value, { manifest: access.connection.manifest, issue: issueIdentity })
  })
}

export async function readMiotsuProject(
  access: MiotsuReaderAccess,
  projectRef: string,
  counter?: MiotsuRequestCounter
): Promise<MiotsuIssueReadResult<MiotsuProjectCatalog>> {
  if (!miotsuConnectionAdvertises(access.connection, 'projects.read')) {
    return missingCapability('projects.read')
  }
  if (!isMiotsuRouteSegment(projectRef)) {
    return invalidRequest('The project route reference is not a valid Miotsu projectRef.')
  }
  const response = await requestMiotsuJson(
    access,
    `/projects/${encodeURIComponent(projectRef)}`,
    counter
  )
  if (!response.ok) {
    return response
  }
  const project = parseMiotsuProject(response.json, access.connection.manifest)
  return project === null
    ? invalidResponse('The Miotsu API did not return a project catalog Kairo can render.')
    : { ok: true, value: project }
}

export type MiotsuProjectListOptions = Readonly<{
  limit?: number
  cursor?: string
  maxPages?: number
  maxItems?: number
}>

/** The project picker's page; the provider service absorbs Miotsu's cursor. REQ-127. */
export async function listMiotsuProjects(
  access: MiotsuReaderAccess,
  options: MiotsuProjectListOptions = {},
  counter?: MiotsuRequestCounter
): Promise<MiotsuIssueReadResult<MiotsuPage<MiotsuProjectCatalog>>> {
  if (!miotsuConnectionAdvertises(access.connection, 'projects.read')) {
    return missingCapability('projects.read')
  }
  const limit = pageSize(
    options.limit,
    access.connection.manifest.limits.defaultPageSize,
    access.connection.manifest.limits.maxPageSize
  )
  if (limit === null) {
    return invalidRequest('The page limit is invalid.')
  }
  return scanPages(access, '/projects', {
    query: new URLSearchParams({ limit: String(limit) }),
    limit,
    ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
    ...(options.maxPages === undefined ? {} : { maxPages: options.maxPages }),
    ...(options.maxItems === undefined ? {} : { maxItems: options.maxItems }),
    ...(counter === undefined ? {} : { counter }),
    parse: (value) => parseMiotsuProject(value, access.connection.manifest),
    itemKey: (project) => project.ref ?? project.key ?? project.id ?? ''
  })
}
