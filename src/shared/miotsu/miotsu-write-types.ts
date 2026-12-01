import type { MiotsuCredentialError } from './miotsu-credential-types'
import type {
  MiotsuComment,
  MiotsuConnectionIdentity,
  MiotsuIssue,
  MiotsuIssuePullRequest
} from './miotsu-issue-types'

/** The create body from `profiles/planning-v1/03-operations.md` section 2. REQ-119. */
export type MiotsuIssueCreateArgs = Readonly<{
  project: string
  title: string
  description?: string
  stateId?: string
  assigneeUserId?: string | null
  priority?: string | null
  parentId?: string | null
  labelIds?: readonly string[]
}>

export type MiotsuIssueCommentArgs = Readonly<{
  issue: string
  body: string
  replyToId?: string | null
}>

/**
 * `version` is the ETag value from the last read; when omitted the write module reads first.
 * `ifMatch` is the raw strong ETag form, accepted for CLI parity with `--if-match`.
 */
export type MiotsuIssueTransitionArgs = Readonly<{
  issue: string
  toStateId: string
  comment?: string
  version?: number
  ifMatch?: string
}>

export type MiotsuPullRequestLinkArgs = Readonly<{
  issue: string
  url: string
  title?: string
  provider?: string
}>

export type MiotsuPullRequestUnlinkArgs = Readonly<{
  issue: string
  linkId: string
}>

export type MiotsuIssueWriteResult =
  | { ok: true; connection: MiotsuConnectionIdentity; issue: MiotsuIssue }
  | { ok: false; error: MiotsuCredentialError }

export type MiotsuCommentWriteResult =
  | { ok: true; connection: MiotsuConnectionIdentity; comment: MiotsuComment }
  | { ok: false; error: MiotsuCredentialError }

export type MiotsuPullRequestLinkResult =
  | {
      ok: true
      connection: MiotsuConnectionIdentity
      pullRequest: MiotsuIssuePullRequest
      /** False when Miotsu returned the existing link for the same URL. */
      created: boolean
    }
  | { ok: false; error: MiotsuCredentialError }

export type MiotsuPullRequestUnlinkResult =
  | { ok: true; connection: MiotsuConnectionIdentity }
  | { ok: false; error: MiotsuCredentialError }
