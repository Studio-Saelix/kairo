import type { SaelixConnectManifest } from '../../../shared/saelix-connect/discovery-manifest'
import type {
  MiotsuComment,
  MiotsuIssue,
  MiotsuIssueAttachment,
  MiotsuIssueLink,
  MiotsuIssuePullRequest
} from '../../../shared/miotsu/miotsu-issue-types'
import {
  deriveMiotsuCommentWebUrl,
  deriveMiotsuIssueWebUrl,
  normalizeMiotsuHttpsUrl
} from './miotsu-issue-url'

export type MiotsuModelContext = Readonly<{
  manifest: SaelixConnectManifest
  /** Project ref when the caller already knows it, so a missing server `webUrl` can be derived. */
  projectRef?: string | null
  projectKey?: string | null
}>

export type MiotsuPageEnvelope = Readonly<{
  items: readonly unknown[]
  nextCursor: string | null
}>

export function readMiotsuPage(value: unknown, cursorMaxLength: number): MiotsuPageEnvelope | null {
  if (!isRecord(value) || !Array.isArray(value.items)) {
    return null
  }
  const rawCursor = value.nextCursor
  if (rawCursor !== null && rawCursor !== undefined) {
    if (typeof rawCursor !== 'string' || rawCursor.length === 0) {
      return null
    }
    if (rawCursor.length > cursorMaxLength) {
      return null
    }
  }
  return {
    items: value.items,
    nextCursor: typeof rawCursor === 'string' ? rawCursor : null
  }
}

export function parseMiotsuIssue(value: unknown, context: MiotsuModelContext): MiotsuIssue | null {
  if (!isRecord(value)) {
    return null
  }
  const id = text(value.id)
  const projectId = text(value.projectId)
  const identifier = text(value.identifier)
  const title = text(value.title)
  const description = text(value.description)
  const stateId = text(value.stateId)
  const version = value.version
  const createdAt = text(value.createdAt)
  const updatedAt = text(value.updatedAt)
  if (
    id === null ||
    projectId === null ||
    identifier === null ||
    title === null ||
    description === null ||
    stateId === null ||
    createdAt === null ||
    updatedAt === null ||
    !isPositiveInteger(version)
  ) {
    return null
  }
  const webOrigin = context.manifest.web.baseUrl
  const serverWebUrl = normalizeMiotsuHttpsUrl(value.webUrl, { webOrigin })
  return {
    id,
    projectId,
    identifier,
    title,
    description,
    stateId,
    assigneeUserId: nullableText(value.assigneeUserId),
    priority: nullableText(value.priority),
    parentId: nullableText(value.parentId),
    labelIds: stringArray(value.labelIds),
    links: issueLinks(value.links),
    pullRequests: pullRequests(value.pullRequests),
    attachments: attachments(value.attachments),
    webUrl:
      serverWebUrl ??
      deriveMiotsuIssueWebUrl(context.manifest, {
        identifier,
        projectRef: context.projectRef ?? null,
        projectKey: context.projectKey ?? null
      }),
    version,
    archived: value.archived === true,
    createdAt,
    updatedAt
  }
}

export function parseMiotsuComment(
  value: unknown,
  context: Readonly<{ manifest: SaelixConnectManifest; issueWebUrl: string | null }>
): MiotsuComment | null {
  if (!isRecord(value)) {
    return null
  }
  const id = text(value.id)
  const issueId = text(value.issueId)
  const body = text(value.body)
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
  const webUrl =
    normalizeMiotsuHttpsUrl(value.webUrl, {
      webOrigin: context.manifest.web.baseUrl,
      allowCommentFragment: true
    }) ?? deriveMiotsuCommentWebUrl(context.issueWebUrl, id)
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
    webUrl
  }
}

function issueLinks(value: unknown): readonly MiotsuIssueLink[] {
  if (!Array.isArray(value)) {
    return []
  }
  const links: MiotsuIssueLink[] = []
  for (const entry of value) {
    if (!isRecord(entry)) {
      continue
    }
    const id = text(entry.id)
    const targetIssueId = text(entry.targetIssueId)
    const kind = entry.kind
    if (
      id === null ||
      targetIssueId === null ||
      (kind !== 'blocks' && kind !== 'relates' && kind !== 'duplicates')
    ) {
      continue
    }
    links.push({ id, kind, targetIssueId })
  }
  return links
}

function pullRequests(value: unknown): readonly MiotsuIssuePullRequest[] {
  if (!Array.isArray(value)) {
    return []
  }
  const pullRequests: MiotsuIssuePullRequest[] = []
  for (const entry of value) {
    if (!isRecord(entry)) {
      continue
    }
    const id = text(entry.id)
    if (id === null) {
      continue
    }
    const state = entry.state
    pullRequests.push({
      id,
      url: normalizeMiotsuHttpsUrl(entry.url, { allowQuery: true }),
      title: text(entry.title),
      provider: text(entry.provider),
      state:
        state === 'open' || state === 'merged' || state === 'closed' || state === 'unknown'
          ? state
          : 'unknown'
    })
  }
  return pullRequests
}

function attachments(value: unknown): readonly MiotsuIssueAttachment[] {
  if (!Array.isArray(value)) {
    return []
  }
  const metadata: MiotsuIssueAttachment[] = []
  for (const entry of value) {
    if (!isRecord(entry)) {
      continue
    }
    const id = text(entry.id)
    const filename = text(entry.filename)
    const contentType = text(entry.contentType)
    const sizeBytes = entry.sizeBytes
    if (
      id === null ||
      filename === null ||
      contentType === null ||
      typeof sizeBytes !== 'number' ||
      !Number.isSafeInteger(sizeBytes) ||
      sizeBytes < 0
    ) {
      continue
    }
    metadata.push({ id, filename, contentType, sizeBytes })
  }
  return metadata
}

function readAuthor(value: unknown): Readonly<{ id: string; name: string }> | null {
  if (!isRecord(value)) {
    return null
  }
  const id = text(value.id)
  const name = text(value.name)
  return id === null || name === null ? null : { id, name }
}

function stringArray(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    return []
  }
  return value.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function nullableText(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
