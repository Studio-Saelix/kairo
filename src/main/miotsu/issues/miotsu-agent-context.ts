import type { MiotsuCredentialError } from '../../../shared/miotsu/miotsu-credential-types'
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
import { deriveMiotsuIssueWebUrl } from './miotsu-issue-url'
import type {
  MiotsuAgentContext,
  MiotsuComment,
  MiotsuIssue,
  MiotsuIssueAttachment,
  MiotsuIssueReadResult,
  MiotsuProjectCatalog
} from '../../../shared/miotsu/miotsu-issue-types'

const REQUEST_BUDGET = 4
const MAX_COMMENTS = 50
const MAX_COMMENT_CHARS = 8_000
const MAX_DESCRIPTION_CHARS = 20_000

export type MiotsuAgentContextOptions = Readonly<{
  /** The project route reference; falls back to the issue's projectId. */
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

  const projectRef = options.project ?? issue.projectId
  let project: MiotsuProjectCatalog | null = null
  if (projectRef.length > 0) {
    const result = await readMiotsuProject(access, projectRef, counter)
    if (result.ok) {
      project = result.value
      if (issue.webUrl === null) {
        issue = {
          ...issue,
          webUrl: deriveMiotsuIssueWebUrl(access.connection.manifest, {
            identifier: issue.identifier,
            projectRef: project.ref ?? projectRef,
            projectKey: project.key
          })
        }
      }
    } else if (result.error.code === 'reauth_required') {
      return result
    } else {
      notices.push(`The project catalog was unavailable: ${result.error.message}`)
    }
  }

  const commentsResult = await listMiotsuComments(
    access,
    issue.id,
    { limit: Math.min(MAX_COMMENTS, access.connection.manifest.limits.maxPageSize) },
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
        filename: entry.filename,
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
  const boundedComments = comments.slice(0, MAX_COMMENTS).map((comment) => {
    if (comment.body.length <= MAX_COMMENT_CHARS) {
      return comment
    }
    truncated = true
    return { ...comment, body: comment.body.slice(0, MAX_COMMENT_CHARS) }
  })
  if (comments.length > boundedComments.length) {
    truncated = true
  }
  return {
    issue: description === issue.description ? issue : { ...issue, description },
    comments: boundedComments,
    truncated
  }
}
