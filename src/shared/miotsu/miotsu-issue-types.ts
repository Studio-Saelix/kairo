import type { MiotsuCredentialError } from './miotsu-credential-types'

/** The form a caller used to name an issue; only `id` is durable. REQ-102. */
export type MiotsuIssueReference =
  | Readonly<{ kind: 'id'; id: string }>
  | Readonly<{ kind: 'identifier'; projectKey: string; sequenceNumber: string; identifier: string }>

export type MiotsuIssueLink = Readonly<{
  id: string
  kind: 'blocks' | 'relates' | 'duplicates'
  targetIssueId: string
}>

export type MiotsuIssuePullRequest = Readonly<{
  id: string
  /** WHATWG-parsed HTTPS URL, or null when the server value failed the URL policy. */
  url: string | null
  title: string | null
  provider: string | null
  state: 'open' | 'merged' | 'closed' | 'unknown'
}>

export type MiotsuIssueAttachment = Readonly<{
  id: string
  filename: string
  contentType: string
  sizeBytes: number
}>

/** The issue read model with every URL already passed through the WHATWG URL policy. */
export type MiotsuIssue = Readonly<{
  id: string
  projectId: string
  /** Route reference when the read model exposes it; never an opaque project id. */
  projectRef: string | null
  /** Human project key from the read model or derived from the identifier prefix. */
  projectKey: string | null
  identifier: string
  title: string
  description: string
  stateId: string
  assigneeUserId: string | null
  priority: string | null
  parentId: string | null
  labelIds: readonly string[]
  links: readonly MiotsuIssueLink[]
  pullRequests: readonly MiotsuIssuePullRequest[]
  attachments: readonly MiotsuIssueAttachment[]
  webUrl: string | null
  version: number
  archived: boolean
  createdAt: string
  updatedAt: string
}>

export type MiotsuComment = Readonly<{
  id: string
  issueId: string
  body: string
  author: Readonly<{ id: string; name: string }>
  replyToId: string | null
  createdAt: string
  updatedAt: string
  version: number
  deleted: boolean
  webUrl: string | null
}>

export type MiotsuProjectState = Readonly<{
  id: string
  name: string
  /** The Planning Profile's state type, such as `completed`; a display name is not authoritative. */
  stateType?: string | null
}>

export type MiotsuProjectCatalog = Readonly<{
  id: string | null
  ref: string | null
  key: string | null
  name: string | null
  states: readonly MiotsuProjectState[]
  labels: readonly MiotsuProjectState[]
  issueTypes: readonly MiotsuProjectState[]
  webUrl: string | null
}>

export type MiotsuPage<T> = Readonly<{
  items: readonly T[]
  nextCursor: string | null
  pagesFetched: number
  duplicatesSkipped: number
  invalidItemsSkipped: number
  /** True when the scan stopped at a caller cap rather than the server's last page. */
  truncated: boolean
}>

/** The four-request agent context from `profiles/planning-v1/02-capabilities.md` section 5. */
export type MiotsuAgentContext = Readonly<{
  issue: MiotsuIssue
  project: MiotsuProjectCatalog | null
  comments: readonly MiotsuComment[]
  /** Number of comments included after the context byte cap; compare with `commentsNextCursor`. */
  commentCount: number
  commentsNextCursor: string | null
  attachments: readonly MiotsuIssueAttachment[]
  /** False when the instance does not advertise `attachments.read`. */
  attachmentsRequested: boolean
  requests: number
  requestBudget: 4
  truncated: boolean
  notices: readonly string[]
}>

export type MiotsuIssueReadResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: MiotsuCredentialError }

/** What the CLI and RPC return; it never carries a token. */
export type MiotsuConnectionIdentity = Readonly<{
  installationId: string
  apiOrigin: string
  account: string
}>

export type MiotsuIssueGetResult =
  | { ok: true; connection: MiotsuConnectionIdentity; issue: MiotsuIssue }
  | { ok: false; error: MiotsuCredentialError }

export type MiotsuIssueListResult =
  | { ok: true; connection: MiotsuConnectionIdentity; page: MiotsuPage<MiotsuIssue> }
  | { ok: false; error: MiotsuCredentialError }

export type MiotsuIssueCommentsResult =
  | { ok: true; connection: MiotsuConnectionIdentity; page: MiotsuPage<MiotsuComment> }
  | { ok: false; error: MiotsuCredentialError }

/** The project picker's page; each item is the catalog the filters and transition picker read. */
export type MiotsuProjectListResult =
  | { ok: true; connection: MiotsuConnectionIdentity; page: MiotsuPage<MiotsuProjectCatalog> }
  | { ok: false; error: MiotsuCredentialError }

export type MiotsuProjectGetResult =
  | { ok: true; connection: MiotsuConnectionIdentity; project: MiotsuProjectCatalog }
  | { ok: false; error: MiotsuCredentialError }

export type MiotsuIssueContextResult =
  | { ok: true; connection: MiotsuConnectionIdentity; context: MiotsuAgentContext }
  | { ok: false; error: MiotsuCredentialError }
