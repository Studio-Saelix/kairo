import type { SaelixConnectManifest } from '../../../shared/saelix-connect/discovery-manifest'
import type {
  MiotsuIssue,
  MiotsuIssueAttachment,
  MiotsuIssueLink,
  MiotsuIssuePullRequest
} from '../../../shared/miotsu/miotsu-issue-types'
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
  routeText,
  stringArray,
  teamRefOf,
  text
} from './miotsu-model-values'

export type MiotsuModelContext = Readonly<{
  manifest: SaelixConnectManifest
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
  const title = display(value.title)
  const description = display(value.description)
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
  const projectRef = routeText(value.projectRef)
  const projectKey =
    routeText(value.projectKey) ??
    projectKeyFromRef(projectRef) ??
    projectKeyFromIdentifier(identifier)
  return {
    id,
    projectId,
    projectRef,
    projectKey,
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
    webUrl: issueWebUrl(context.manifest, value.webUrl, {
      identifier,
      projectRef,
      projectKey
    }),
    version,
    archived: value.archived === true,
    createdAt,
    updatedAt
  }
}

function issueWebUrl(
  manifest: SaelixConnectManifest,
  serverWebUrl: unknown,
  identity: Readonly<{ identifier: string; projectRef: string | null; projectKey: string | null }>
): string | null {
  const server = normalizeMiotsuHttpsUrl(serverWebUrl, { webOrigin: manifest.web.baseUrl })
  if (server !== null && !isMiotsuAttachmentRawUrl(server)) {
    return server
  }
  if (identity.projectKey === null) {
    return null
  }
  const teamRef = teamRefOf(identity.projectRef)
  const resolved = resolveMiotsuBrowserUrl({
    manifest,
    target: {
      kind: 'issue',
      projectKey: identity.projectKey,
      ...(teamRef === undefined ? {} : { teamRef }),
      identifier: identity.identifier
    }
  })
  return resolved.ok ? resolved.url : null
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
    const pullRequest = parseMiotsuPullRequestLink(entry)
    if (pullRequest !== null) {
      pullRequests.push(pullRequest)
    }
  }
  return pullRequests
}

/** One pull-request link DTO from a read model or a `pullRequests.link` response. REQ-123. */
export function parseMiotsuPullRequestLink(value: unknown): MiotsuIssuePullRequest | null {
  if (!isRecord(value)) {
    return null
  }
  const id = text(value.id)
  if (id === null) {
    return null
  }
  const state = value.state
  return {
    id,
    url: normalizeMiotsuHttpsUrl(value.url, { allowQuery: true, allowFragment: true }),
    title: display(value.title),
    provider: display(value.provider),
    state:
      state === 'open' || state === 'merged' || state === 'closed' || state === 'unknown'
        ? state
        : 'unknown'
  }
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
    const filename = display(entry.filename)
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

function projectKeyFromIdentifier(identifier: string): string | null {
  const dash = identifier.lastIndexOf('-')
  return dash > 0 ? routeText(identifier.slice(0, dash)) : null
}

function projectKeyFromRef(projectRef: string | null): string | null {
  if (projectRef === null) {
    return null
  }
  return routeText(projectRef.includes('.') ? projectRef.split('.').slice(1).join('.') : projectRef)
}
