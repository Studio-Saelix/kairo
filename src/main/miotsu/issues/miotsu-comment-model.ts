import type { SaelixConnectManifest } from '../../../shared/saelix-connect/discovery-manifest'
import type { MiotsuComment } from '../../../shared/miotsu/miotsu-issue-types'
import {
  normalizeMiotsuHttpsUrl,
  resolveMiotsuBrowserUrl
} from '../../../shared/miotsu/miotsu-browser-url'
import { isMiotsuAttachmentRawUrl } from '../../../shared/miotsu/miotsu-text-redaction'
import {
  display,
  isPositiveInteger,
  isRecord,
  nullableText,
  readAuthor,
  teamRefOf,
  text
} from './miotsu-model-values'

export type MiotsuCommentModelContext = Readonly<{
  manifest: SaelixConnectManifest
  issue: Readonly<{
    webUrl: string | null
    identifier: string
    projectRef: string | null
    projectKey: string | null
  }>
}>

export function parseMiotsuComment(
  value: unknown,
  context: MiotsuCommentModelContext
): MiotsuComment | null {
  if (!isRecord(value)) {
    return null
  }
  const id = text(value.id)
  const issueId = text(value.issueId)
  const body = display(value.body)
  const author = readAuthor(value.author)
  const createdAt = text(value.createdAt)
  const updatedAt = text(value.updatedAt)
  const version = value.version
  if (
    id === null ||
    issueId === null ||
    body === null ||
    author === null ||
    createdAt === null ||
    updatedAt === null ||
    !isPositiveInteger(version)
  ) {
    return null
  }
  const deleted = value.deleted === true
  return {
    id,
    issueId,
    body: deleted ? '' : body,
    author,
    replyToId: nullableText(value.replyToId),
    createdAt,
    updatedAt,
    version,
    deleted,
    webUrl: commentWebUrl(context, value.webUrl, id)
  }
}

function commentWebUrl(
  context: MiotsuCommentModelContext,
  serverWebUrl: unknown,
  commentId: string
): string | null {
  const server = normalizeMiotsuHttpsUrl(serverWebUrl, {
    webOrigin: context.manifest.web.baseUrl,
    allowCommentFragment: true
  })
  if (server !== null && !isMiotsuAttachmentRawUrl(server)) {
    const hash = new URL(server).hash
    if (hash === '' || hash === `#comment-${commentId}`) {
      return server
    }
  }
  const projectKey = context.issue.projectKey
  if (projectKey !== null) {
    const teamRef = teamRefOf(context.issue.projectRef)
    const resolved = resolveMiotsuBrowserUrl({
      manifest: context.manifest,
      target: {
        kind: 'comment',
        projectKey,
        ...(teamRef === undefined ? {} : { teamRef }),
        identifier: context.issue.identifier,
        commentId
      }
    })
    if (resolved.ok) {
      return resolved.url
    }
  }
  if (context.issue.webUrl === null) {
    return null
  }
  return normalizeMiotsuHttpsUrl(`${context.issue.webUrl}#comment-${commentId}`, {
    webOrigin: context.manifest.web.baseUrl,
    allowCommentFragment: true
  })
}
