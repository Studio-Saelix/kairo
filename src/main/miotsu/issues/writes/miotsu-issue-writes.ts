import type { MiotsuCredentialError } from '../../../../shared/miotsu/miotsu-credential-types'
import type { MiotsuIssuePullRequest } from '../../../../shared/miotsu/miotsu-issue-types'
import type {
  MiotsuIssueCommentArgs,
  MiotsuIssueCreateArgs,
  MiotsuIssueTransitionArgs,
  MiotsuPullRequestLinkArgs,
  MiotsuPullRequestUnlinkArgs
} from '../../../../shared/miotsu/miotsu-write-types'
import { isMiotsuRouteSegment } from '../../../../shared/miotsu/miotsu-identity'
import { parseMiotsuPullRequestLink } from '../miotsu-issue-model'
import {
  miotsuConnectionAdvertises,
  parseMiotsuIssueReference,
  readMiotsuIssue,
  type MiotsuReaderAccess
} from '../miotsu-issue-reader'
import { invalidRequest, invalidResponse } from '../miotsu-issue-reference'
import {
  runMiotsuIdempotentWrite,
  type MiotsuIdempotentOptions,
  type MiotsuWriteResult
} from './miotsu-idempotency'
import {
  parseMiotsuIfMatch,
  sendMiotsuWrite,
  type MiotsuWriteJsonResult
} from './miotsu-write-request'
import {
  missingCapability,
  parseCommentResponse,
  parseIssueResponse,
  parsePullRequestUrl,
  withCurrentVersion,
  type CommentWriteResult,
  type IssueWriteResult
} from './miotsu-write-values'

/** `issues.create` with a fresh key reused by every retry of this one logical create. REQ-026. */
export async function createMiotsuIssue(
  access: MiotsuReaderAccess,
  args: MiotsuIssueCreateArgs,
  options: MiotsuIdempotentOptions = {}
): Promise<IssueWriteResult> {
  if (!miotsuConnectionAdvertises(access.connection, 'issues.create')) {
    return missingCapability('issues.create')
  }
  if (!isMiotsuRouteSegment(args.project)) {
    return invalidRequest('The project route reference is not a valid Miotsu projectRef.')
  }
  const title = args.title.trim()
  if (title.length === 0) {
    return invalidRequest('An issue title is required.')
  }
  const body = {
    title,
    ...(args.description === undefined ? {} : { description: args.description }),
    ...(args.stateId === undefined ? {} : { stateId: args.stateId }),
    ...(args.assigneeUserId === undefined ? {} : { assigneeUserId: args.assigneeUserId }),
    ...(args.priority === undefined ? {} : { priority: args.priority }),
    ...(args.parentId === undefined ? {} : { parentId: args.parentId }),
    ...(args.labelIds === undefined ? {} : { labelIds: [...args.labelIds] })
  }
  return runMiotsuIdempotentWrite(
    (key) =>
      parseIssueResponse(
        access,
        sendMiotsuWrite(access, {
          path: `/projects/${encodeURIComponent(args.project)}/issues`,
          method: 'POST',
          body,
          idempotencyKeyRequired: true,
          idempotencyKey: key
        })
      ),
    options
  )
}

/** `comments.create`; a dropped response retries the same key and never posts twice. REQ-128. */
export async function createMiotsuComment(
  access: MiotsuReaderAccess,
  args: MiotsuIssueCommentArgs,
  options: MiotsuIdempotentOptions = {}
): Promise<CommentWriteResult> {
  if (!miotsuConnectionAdvertises(access.connection, 'comments.create')) {
    return missingCapability('comments.create')
  }
  if (args.body.length === 0) {
    return invalidRequest('A comment body is required.')
  }
  const target = await resolveIssueTarget(access, args.issue)
  if (!target.ok) {
    return target
  }
  return runMiotsuIdempotentWrite(
    (key) =>
      parseCommentResponse(
        access,
        sendMiotsuWrite(access, {
          path: `/issues/${encodeURIComponent(target.id)}/comments`,
          method: 'POST',
          body: {
            body: args.body,
            ...(args.replyToId === undefined ? {} : { replyToId: args.replyToId })
          },
          idempotencyKeyRequired: true,
          idempotencyKey: key
        })
      ),
    options
  )
}

/**
 * `issues.transition`. The version comes from the last read unless `version` or `ifMatch` is given.
 * A 412 surfaces the current version from a re-read and is never retried. REQ-027 and REQ-120.
 */
export async function transitionMiotsuIssue(
  access: MiotsuReaderAccess,
  args: MiotsuIssueTransitionArgs,
  options: MiotsuIdempotentOptions = {}
): Promise<IssueWriteResult> {
  if (!miotsuConnectionAdvertises(access.connection, 'issues.transition')) {
    return missingCapability('issues.transition')
  }
  if (args.toStateId.trim().length === 0) {
    return invalidRequest('A target state id is required.')
  }
  const requestedVersion = requestedVersionOf(args)
  if (requestedVersion === null) {
    return invalidRequest('--if-match must be a strong ETag such as "4".')
  }
  const target = await resolveIssueTarget(access, args.issue, requestedVersion === undefined)
  if (!target.ok) {
    return target
  }
  const version = requestedVersion ?? target.version
  if (version === undefined) {
    return invalidResponse('The issue read did not carry the version a transition needs.')
  }
  const comment = args.comment === undefined || args.comment.length === 0 ? undefined : args.comment
  const transition = (key?: string): Promise<MiotsuWriteJsonResult> =>
    sendMiotsuWrite(access, {
      path: `/issues/${encodeURIComponent(target.id)}/transitions`,
      method: 'POST',
      body: {
        toStateId: args.toStateId,
        ...(comment === undefined ? {} : { comment })
      },
      ...(comment === undefined
        ? {}
        : { idempotencyKeyRequired: true, ...(key === undefined ? {} : { idempotencyKey: key }) }),
      ifMatchVersion: version
    })

  const result =
    comment === undefined
      ? await parseIssueResponse(access, transition())
      : await runMiotsuIdempotentWrite(
          (key) => parseIssueResponse(access, transition(key)),
          // A conditional transition is re-read before any retry, never retried blindly. REQ-028.
          { ...options, attempts: 1 }
        )
  if (!result.ok) {
    return { ok: false, error: await withCurrentVersion(access, target.id, result.error) }
  }
  return result
}

/** `pullRequests.link` with an absolute HTTPS URL and no managed Git requirement. REQ-116. */
export async function linkMiotsuPullRequest(
  access: MiotsuReaderAccess,
  args: MiotsuPullRequestLinkArgs,
  options: MiotsuIdempotentOptions = {}
): Promise<MiotsuWriteResult<{ pullRequest: MiotsuIssuePullRequest; created: boolean }>> {
  if (!miotsuConnectionAdvertises(access.connection, 'pullRequests.link')) {
    return missingCapability('pullRequests.link')
  }
  const url = parsePullRequestUrl(args.url)
  if (!url.ok) {
    return url
  }
  const target = await resolveIssueTarget(access, args.issue)
  if (!target.ok) {
    return target
  }
  return runMiotsuIdempotentWrite(async (key) => {
    const response = await sendMiotsuWrite(access, {
      path: `/issues/${encodeURIComponent(target.id)}/pull-requests`,
      method: 'POST',
      body: {
        url: url.value,
        ...(args.title === undefined ? {} : { title: args.title }),
        ...(args.provider === undefined ? {} : { provider: args.provider })
      },
      idempotencyKey: key
    })
    if (!response.ok) {
      return response
    }
    const pullRequest = parseMiotsuPullRequestLink(response.json)
    return pullRequest === null
      ? invalidResponse('The Miotsu API did not return a pull-request link Kairo can render.')
      : { ok: true, value: { pullRequest, created: response.status === 201 } }
  }, options)
}

/** `pullRequests.unlink`; `DELETE` is safe to retry and a 404 means it is already gone. */
export async function unlinkMiotsuPullRequest(
  access: MiotsuReaderAccess,
  args: MiotsuPullRequestUnlinkArgs
): Promise<MiotsuWriteResult<true>> {
  if (!miotsuConnectionAdvertises(access.connection, 'pullRequests.link')) {
    return missingCapability('pullRequests.link')
  }
  if (!isMiotsuRouteSegment(args.linkId)) {
    return invalidRequest('The pull-request link id is not a Miotsu durable id.')
  }
  const target = await resolveIssueTarget(access, args.issue)
  if (!target.ok) {
    return target
  }
  const response = await sendMiotsuWrite(access, {
    path: `/issues/${encodeURIComponent(target.id)}/pull-requests/${encodeURIComponent(args.linkId)}`,
    method: 'DELETE'
  })
  if (response.ok) {
    return { ok: true, value: true }
  }
  if (response.error.status === 404) {
    // A retried DELETE that finds the link gone has reached the requested state, but only when
    // the issue itself is still visible; an unknown issue must stay not_visible.
    const issue = await readMiotsuIssue(access, target.id)
    return issue.ok ? { ok: true, value: true } : issue
  }
  return response
}

type IssueTarget =
  | { ok: true; id: string; version?: number }
  | { ok: false; error: MiotsuCredentialError }

async function resolveIssueTarget(
  access: MiotsuReaderAccess,
  reference: string,
  needVersion = false
): Promise<IssueTarget> {
  const parsed = parseMiotsuIssueReference(reference)
  if (parsed === null) {
    return invalidRequest('Issue must be a durable id or an identifier such as MKT-42.')
  }
  if (parsed.kind === 'id' && !needVersion) {
    return { ok: true, id: parsed.id }
  }
  const issue = await readMiotsuIssue(access, reference)
  if (!issue.ok) {
    return issue
  }
  return { ok: true, id: issue.value.id, version: issue.value.version }
}

function requestedVersionOf(args: MiotsuIssueTransitionArgs): number | undefined | null {
  if (args.version !== undefined) {
    if (!Number.isSafeInteger(args.version) || args.version <= 0) {
      return null
    }
    return args.version
  }
  if (args.ifMatch !== undefined) {
    return parseMiotsuIfMatch(args.ifMatch)
  }
  return undefined
}
