import type { MiotsuSelectionArgs } from '../../../../shared/miotsu/miotsu-credential-types'
import type {
  MiotsuCommentWriteResult,
  MiotsuIssueCommentArgs,
  MiotsuIssueCreateArgs,
  MiotsuIssueTransitionArgs,
  MiotsuIssueWriteResult,
  MiotsuPullRequestLinkArgs,
  MiotsuPullRequestLinkResult,
  MiotsuPullRequestUnlinkArgs,
  MiotsuPullRequestUnlinkResult
} from '../../../../shared/miotsu/miotsu-write-types'
import type { MiotsuApiTransport } from '../../credentials/miotsu-api-client'
import type { MiotsuCredentialStore } from '../../credentials/miotsu-credential-store'
import { getMiotsuCredentialStore } from '../../credentials/miotsu-service'
import { openMiotsuIssueAccess } from '../miotsu-issue-access'
import {
  createMiotsuComment,
  createMiotsuIssue,
  linkMiotsuPullRequest,
  transitionMiotsuIssue,
  unlinkMiotsuPullRequest
} from './miotsu-issue-writes'

export type MiotsuIssueWriteServiceOptions = Readonly<{
  store: MiotsuCredentialStore
  apiTransport?: MiotsuApiTransport
}>

/**
 * The write surface for Miotsu issues. It resolves the saved connection through the same
 * credential path as the S6 reader; no caller ever handles a token.
 */
export class MiotsuIssueWriteService {
  private readonly options: MiotsuIssueWriteServiceOptions

  constructor(options: MiotsuIssueWriteServiceOptions) {
    this.options = options
  }

  async createIssue(
    args: MiotsuIssueCreateArgs & MiotsuSelectionArgs
  ): Promise<MiotsuIssueWriteResult> {
    const opened = await openMiotsuIssueAccess(this.options, args)
    if (!opened.ok) {
      return opened
    }
    const result = await createMiotsuIssue(opened.access, args)
    return result.ok ? { ok: true, connection: opened.connection, issue: result.value } : result
  }

  async createComment(
    args: MiotsuIssueCommentArgs & MiotsuSelectionArgs
  ): Promise<MiotsuCommentWriteResult> {
    const opened = await openMiotsuIssueAccess(this.options, args)
    if (!opened.ok) {
      return opened
    }
    const result = await createMiotsuComment(opened.access, args)
    return result.ok ? { ok: true, connection: opened.connection, comment: result.value } : result
  }

  async transitionIssue(
    args: MiotsuIssueTransitionArgs & MiotsuSelectionArgs
  ): Promise<MiotsuIssueWriteResult> {
    const opened = await openMiotsuIssueAccess(this.options, args)
    if (!opened.ok) {
      return opened
    }
    const result = await transitionMiotsuIssue(opened.access, args)
    return result.ok ? { ok: true, connection: opened.connection, issue: result.value } : result
  }

  async linkPullRequest(
    args: MiotsuPullRequestLinkArgs & MiotsuSelectionArgs
  ): Promise<MiotsuPullRequestLinkResult> {
    const opened = await openMiotsuIssueAccess(this.options, args)
    if (!opened.ok) {
      return opened
    }
    const result = await linkMiotsuPullRequest(opened.access, args)
    return result.ok
      ? {
          ok: true,
          connection: opened.connection,
          pullRequest: result.value.pullRequest,
          created: result.value.created
        }
      : result
  }

  async unlinkPullRequest(
    args: MiotsuPullRequestUnlinkArgs & MiotsuSelectionArgs
  ): Promise<MiotsuPullRequestUnlinkResult> {
    const opened = await openMiotsuIssueAccess(this.options, args)
    if (!opened.ok) {
      return opened
    }
    const result = await unlinkMiotsuPullRequest(opened.access, args)
    return result.ok ? { ok: true, connection: opened.connection } : result
  }
}

let service: MiotsuIssueWriteService | null = null

export function getMiotsuIssueWriteService(): MiotsuIssueWriteService {
  service ??= new MiotsuIssueWriteService({ store: getMiotsuCredentialStore() })
  return service
}

export function _resetMiotsuIssueWriteServiceForTests(): void {
  service = null
}
