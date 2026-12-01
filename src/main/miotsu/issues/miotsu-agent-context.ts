import type { MiotsuCredentialError } from '../../../shared/miotsu/miotsu-credential-types'
import type { SaelixConnectManifest } from '../../../shared/saelix-connect/discovery-manifest'
import { resolveMiotsuBrowserUrl } from '../../../shared/miotsu/miotsu-browser-url'
import { redactMiotsuAttachmentUrls } from '../../../shared/miotsu/miotsu-text-redaction'
import { requestMiotsuApi } from '../credentials/miotsu-api-client'
import { MIOTSU_READ_RESPONSE_LIMITS } from './miotsu-response-guard'
import {
  listMiotsuComments,
  miotsuConnectionAdvertises,
  MiotsuRequestCounter,
  readMiotsuIssue,
  readMiotsuProject,
  type MiotsuReaderAccess
} from './miotsu-issue-reader'
import type {
  MiotsuAgentContext,
  MiotsuComment,
  MiotsuIssue,
  MiotsuIssueAttachment,
  MiotsuIssueReadResult,
  MiotsuProjectCatalog
} from '../../../shared/miotsu/miotsu-issue-types'

const REQUEST_BUDGET = 4
const MAX_CONTEXT_COMMENT_CHARS = 200_000
const MAX_COMMENT_CHARS = 8_000
const MAX_DESCRIPTION_CHARS = 20_000

export type MiotsuAgentContextOptions = Readonly<{
  /** The project route reference; when omitted the issue read model must expose one. */
  project?: string
}>

/**
 * Assembles the agent context from the issue, project catalog, comments and attachment metadata in
 * at most four requests. There is no agent-specific endpoint. REQ-117.
 */
export async function readMiotsuAgentContext(
  access: MiotsuReaderAccess,
  issueReference: string,
  options: MiotsuAgentContextOptions = {}
): Promise<MiotsuIssueReadResult<MiotsuAgentContext>> {
  if (!miotsuConnectionAdvertises(access.connection, 'agentContext.read')) {
    return {
      ok: false,
      error: {
        code: 'invalid_request',
        message: 'This Miotsu connection does not advertise the agentContext.read capability.',
        detail: 'capability_not_advertised'
      }
    }
  }
  const counter = new MiotsuRequestCounter()
  const notices: string[] = []

  const issueResult = await readMiotsuIssue(access, issueReference, counter)
  if (!issueResult.ok) {
    return issueResult
  }
  let issue = issueResult.value

  const projectRef = options.project ?? issue.projectRef ?? issue.projectKey
  if (projectRef === null) {
    return {
      ok: false,
      error: {
        code: 'invalid_request',
        message:
          'The issue read model did not expose a project reference. Pass --project <projectRef> to load the state catalog.',
        detail: 'project_ref_required'
      }
    }
  }

  let project: MiotsuProjectCatalog | null = null
  const projectResult = await readMiotsuProject(access, projectRef, counter)
  if (projectResult.ok) {
    project = projectResult.value
    if (issue.webUrl === null) {
      issue = {
        ...issue,
        webUrl: deriveIssueWebUrl(access.connection.manifest, issue, project, projectRef)
      }
    }
  } else if (projectResult.error.code === 'reauth_required') {
    return projectResult
  } else {
    notices.push(`The project catalog was unavailable: ${projectResult.error.message}`)
  }

  const commentsResult = await listMiotsuComments(
    access,
    issue.id,
    // One page at the manifest maximum: a long thread must never add a fifth request.
    { limit: access.connection.manifest.limits.maxPageSize, maxPages: 1 },
    counter
  )
  if (!commentsResult.ok) {
    return commentsResult
  }

  let attachments = issue.attachments
  let attachmentsRequested = false
  if (miotsuConnectionAdvertises(access.connection, 'attachments.read')) {
    attachmentsRequested = true
    const result = await readMiotsuAttachments(access, issue.id, counter)
    if (result.ok) {
      attachments = result.value
    } else if (result.error.code === 'reauth_required') {
      return result
    } else {
      notices.push(`Attachment metadata was unavailable: ${result.error.message}`)
    }
  }

  const bounded = boundContext(issue, commentsResult.value.items)
  const requests = counter.requests
  if (requests > REQUEST_BUDGET) {
    return {
      ok: false,
      error: {
        code: 'invalid_response',
        message: `The agent context needed ${requests} requests, above the four-request budget.`
      }
    }
  }
  return {
    ok: true,
    value: {
      issue: bounded.issue,
      project,
      comments: bounded.comments,
      commentCount: bounded.comments.length,
      commentsNextCursor: commentsResult.value.nextCursor,
      attachments,
      attachmentsRequested,
      requests,
      requestBudget: REQUEST_BUDGET,
      truncated: bounded.truncated || commentsResult.value.truncated,
      notices
    }
  }
}

function deriveIssueWebUrl(
  manifest: SaelixConnectManifest,
  issue: MiotsuIssue,
  project: MiotsuProjectCatalog,
  fallbackProjectRef: string
): string | null {
  const projectKey = project.key ?? issue.projectKey
  if (projectKey === null) {
    return null
  }
  const projectRef = project.ref ?? fallbackProjectRef
  const teamRef = projectRef.includes('.') ? projectRef.split('.')[0] : undefined
  const resolved = resolveMiotsuBrowserUrl({
    manifest,
    target: {
      kind: 'issue',
      projectKey,
      ...(teamRef === undefined || teamRef === '' ? {} : { teamRef }),
      identifier: issue.identifier
    }
  })
  return resolved.ok ? resolved.url : null
}

async function readMiotsuAttachments(
  access: MiotsuReaderAccess,
  issueId: string,
  counter: MiotsuRequestCounter
): Promise<
  | { ok: true; value: readonly MiotsuIssueAttachment[] }
  | { ok: false; error: MiotsuCredentialError }
> {
  counter.count()
  const limit = Math.min(
    access.connection.manifest.limits.defaultPageSize,
    access.connection.manifest.limits.maxPageSize
  )
  const response = await requestMiotsuApi({
    connection: access.connection,
    token: access.token,
    path: `/issues/${encodeURIComponent(issueId)}/attachments?limit=${limit}`,
    limits: MIOTSU_READ_RESPONSE_LIMITS,
    ...(access.transport === undefined ? {} : { transport: access.transport })
  })
  if (!response.ok) {
    return response
  }
  return { ok: true, value: parseAttachmentMetadata(response.json) }
}

function parseAttachmentMetadata(value: unknown): readonly MiotsuIssueAttachment[] {
  const envelope = isRecord(value) && 'items' in value ? value.items : value
  if (!Array.isArray(envelope)) {
    return []
  }
  const metadata: MiotsuIssueAttachment[] = []
  for (const entry of envelope) {
    if (!isRecord(entry)) {
      continue
    }
    if (
      typeof entry.id === 'string' &&
      entry.id.length > 0 &&
      typeof entry.filename === 'string' &&
      typeof entry.contentType === 'string' &&
      typeof entry.sizeBytes === 'number' &&
      Number.isSafeInteger(entry.sizeBytes) &&
      entry.sizeBytes >= 0
    ) {
      metadata.push({
        id: entry.id,
        filename: redactMiotsuAttachmentUrls(entry.filename),
        contentType: entry.contentType,
        sizeBytes: entry.sizeBytes
      })
    }
  }
  return metadata
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function boundContext(
  issue: MiotsuIssue,
  comments: readonly MiotsuComment[]
): {
  issue: MiotsuIssue
  comments: MiotsuAgentContext['comments']
  truncated: boolean
} {
  let truncated = false
  const description =
    issue.description.length > MAX_DESCRIPTION_CHARS
      ? issue.description.slice(0, MAX_DESCRIPTION_CHARS)
      : issue.description
  if (description.length !== issue.description.length) {
    truncated = true
  }
  const boundedComments: MiotsuComment[] = []
  let usedChars = 0
  for (const comment of comments) {
    const remaining = MAX_CONTEXT_COMMENT_CHARS - usedChars
    if (remaining <= 0) {
      truncated = true
      break
    }
    const limit = Math.min(MAX_COMMENT_CHARS, remaining)
    if (comment.body.length > limit) {
      truncated = true
      boundedComments.push({ ...comment, body: comment.body.slice(0, limit) })
      usedChars += limit
      break
    }
    boundedComments.push(comment)
    usedChars += comment.body.length
  }
  return {
    issue: description === issue.description ? issue : { ...issue, description },
    comments: boundedComments,
    truncated
  }
}
