import type { MiotsuCredentialError } from '../../../../shared/miotsu/miotsu-credential-types'
import type { MiotsuComment, MiotsuIssue } from '../../../../shared/miotsu/miotsu-issue-types'
import { normalizeMiotsuHttpsUrl } from '../../../../shared/miotsu/miotsu-browser-url'
import { parseMiotsuComment } from '../miotsu-comment-model'
import { parseMiotsuIssue } from '../miotsu-issue-model'
import { readMiotsuIssue, type MiotsuReaderAccess } from '../miotsu-issue-reader'
import { invalidRequest, invalidResponse } from '../miotsu-issue-reference'
import type { MiotsuWriteResult } from './miotsu-idempotency'
import type { MiotsuWriteJsonResult } from './miotsu-write-request'

const MAX_PULL_REQUEST_URL_LENGTH = 2048

export type IssueWriteResult = MiotsuWriteResult<MiotsuIssue>
export type CommentWriteResult = MiotsuWriteResult<MiotsuComment>

export async function parseIssueResponse(
  access: MiotsuReaderAccess,
  pending: Promise<MiotsuWriteJsonResult>
): Promise<IssueWriteResult> {
  const response = await pending
  if (!response.ok) {
    return response
  }
  const issue = parseMiotsuIssue(response.json, { manifest: access.connection.manifest })
  return issue === null
    ? invalidResponse('The Miotsu API did not return an issue write model Kairo can render.')
    : { ok: true, value: issue }
}

export async function parseCommentResponse(
  access: MiotsuReaderAccess,
  pending: Promise<MiotsuWriteJsonResult>
): Promise<CommentWriteResult> {
  const response = await pending
  if (!response.ok) {
    return response
  }
  const comment = parseMiotsuComment(response.json, {
    manifest: access.connection.manifest,
    issue: { webUrl: null, identifier: '', projectRef: null, projectKey: null }
  })
  return comment === null
    ? invalidResponse('The Miotsu API did not return a comment write model Kairo can render.')
    : { ok: true, value: comment }
}

/** A 412 carries the version from a re-read so the caller can retry deliberately. REQ-027. */
export async function withCurrentVersion(
  access: MiotsuReaderAccess,
  issueId: string,
  error: MiotsuCredentialError
): Promise<MiotsuCredentialError> {
  if (error.code !== 'precondition_failed') {
    return error
  }
  const current = await readMiotsuIssue(access, issueId)
  if (!current.ok) {
    return error
  }
  return {
    ...error,
    currentVersion: current.value.version,
    message: `The Miotsu issue changed since it was read; it is now version ${current.value.version}. Re-read it and retry with the new version.`
  }
}

type UrlResult = { ok: true; value: string } | { ok: false; error: MiotsuCredentialError }

export function parsePullRequestUrl(value: string): UrlResult {
  if (value.length === 0 || value.length > MAX_PULL_REQUEST_URL_LENGTH) {
    return invalidRequest('A pull-request URL is required and must be at most 2048 characters.')
  }
  const normalized = normalizeMiotsuHttpsUrl(value, { allowQuery: true, allowFragment: true })
  return normalized === null
    ? invalidRequest(
        'A pull-request URL must be an absolute HTTPS URL with no userinfo. Kairo rejects any other scheme.'
      )
    : { ok: true, value: normalized }
}

export function missingCapability(capability: string): {
  ok: false
  error: MiotsuCredentialError
} {
  return {
    ok: false,
    error: {
      code: 'invalid_request',
      message: `This Miotsu connection does not advertise the ${capability} capability.`,
      detail: 'capability_not_advertised'
    }
  }
}
