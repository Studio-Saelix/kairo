import type { MiotsuSelectionArgs } from '../../../shared/miotsu/miotsu-credential-types'
import type {
  MiotsuIssueCommentsResult,
  MiotsuIssueContextResult,
  MiotsuIssueGetResult,
  MiotsuIssueListResult,
  MiotsuProjectGetResult,
  MiotsuProjectListResult
} from '../../../shared/miotsu/miotsu-issue-types'
import type { MiotsuApiTransport } from '../credentials/miotsu-api-client'
import type { MiotsuCredentialStore } from '../credentials/miotsu-credential-store'
import { getMiotsuCredentialStore } from '../credentials/miotsu-service'
import { readMiotsuAgentContext } from './miotsu-agent-context'
import { openMiotsuIssueAccess } from './miotsu-issue-access'
import {
  listMiotsuComments,
  listMiotsuIssues,
  listMiotsuProjects,
  readMiotsuIssue,
  readMiotsuProject,
  searchMiotsuIssues,
  type MiotsuCommentListOptions,
  type MiotsuIssueListOptions,
  type MiotsuIssueSearchOptions,
  type MiotsuProjectListOptions
} from './miotsu-issue-reader'

export type MiotsuIssueGetArgs = MiotsuSelectionArgs & Readonly<{ issue: string }>

export type MiotsuIssueListArgs = MiotsuSelectionArgs & MiotsuIssueListOptions

export type MiotsuIssueSearchArgs = MiotsuSelectionArgs & MiotsuIssueSearchOptions

export type MiotsuIssueCommentsArgs = MiotsuSelectionArgs &
  MiotsuCommentListOptions &
  Readonly<{ issue: string }>

export type MiotsuIssueContextArgs = MiotsuSelectionArgs &
  Readonly<{ issue: string; project?: string }>

export type MiotsuProjectListArgs = MiotsuSelectionArgs & MiotsuProjectListOptions

export type MiotsuProjectGetArgs = MiotsuSelectionArgs & Readonly<{ project: string }>

export type MiotsuIssueServiceOptions = Readonly<{
  store: MiotsuCredentialStore
  apiTransport?: MiotsuApiTransport
}>

/**
 * Read-only Miotsu issue access. Every method resolves the saved connection and token through the
 * S5B credential store and client; no write route exists here. S6 scope.
 */
export class MiotsuIssueService {
  private readonly store: MiotsuCredentialStore
  private readonly apiTransport: MiotsuApiTransport | undefined

  constructor(options: MiotsuIssueServiceOptions) {
    this.store = options.store
    this.apiTransport = options.apiTransport
  }

  async getIssue(args: MiotsuIssueGetArgs): Promise<MiotsuIssueGetResult> {
    const resolved = await this.open(args)
    if (!resolved.ok) {
      return resolved
    }
    const result = await readMiotsuIssue(resolved.access, args.issue)
    return result.ok ? { ok: true, connection: resolved.connection, issue: result.value } : result
  }

  async listIssues(args: MiotsuIssueListArgs): Promise<MiotsuIssueListResult> {
    const resolved = await this.open(args)
    if (!resolved.ok) {
      return resolved
    }
    const result = await listMiotsuIssues(resolved.access, args)
    return result.ok ? { ok: true, connection: resolved.connection, page: result.value } : result
  }

  async searchIssues(args: MiotsuIssueSearchArgs): Promise<MiotsuIssueListResult> {
    const resolved = await this.open(args)
    if (!resolved.ok) {
      return resolved
    }
    const result = await searchMiotsuIssues(resolved.access, args)
    return result.ok ? { ok: true, connection: resolved.connection, page: result.value } : result
  }

  async listComments(args: MiotsuIssueCommentsArgs): Promise<MiotsuIssueCommentsResult> {
    const resolved = await this.open(args)
    if (!resolved.ok) {
      return resolved
    }
    const result = await listMiotsuComments(resolved.access, args.issue, {
      ...(args.createdSince === undefined ? {} : { createdSince: args.createdSince }),
      ...(args.limit === undefined ? {} : { limit: args.limit }),
      ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
      ...(args.maxPages === undefined ? {} : { maxPages: args.maxPages }),
      ...(args.maxItems === undefined ? {} : { maxItems: args.maxItems })
    })
    return result.ok ? { ok: true, connection: resolved.connection, page: result.value } : result
  }

  async getContext(args: MiotsuIssueContextArgs): Promise<MiotsuIssueContextResult> {
    const resolved = await this.open(args)
    if (!resolved.ok) {
      return resolved
    }
    const result = await readMiotsuAgentContext(
      resolved.access,
      args.issue,
      args.project === undefined ? {} : { project: args.project }
    )
    return result.ok ? { ok: true, connection: resolved.connection, context: result.value } : result
  }

  async listProjects(args: MiotsuProjectListArgs): Promise<MiotsuProjectListResult> {
    const resolved = await this.open(args)
    if (!resolved.ok) {
      return resolved
    }
    const result = await listMiotsuProjects(resolved.access, {
      ...(args.limit === undefined ? {} : { limit: args.limit }),
      ...(args.cursor === undefined ? {} : { cursor: args.cursor }),
      ...(args.maxPages === undefined ? {} : { maxPages: args.maxPages }),
      ...(args.maxItems === undefined ? {} : { maxItems: args.maxItems })
    })
    return result.ok ? { ok: true, connection: resolved.connection, page: result.value } : result
  }

  async getProject(args: MiotsuProjectGetArgs): Promise<MiotsuProjectGetResult> {
    const resolved = await this.open(args)
    if (!resolved.ok) {
      return resolved
    }
    const result = await readMiotsuProject(resolved.access, args.project)
    return result.ok ? { ok: true, connection: resolved.connection, project: result.value } : result
  }

  private open(args: MiotsuSelectionArgs) {
    return openMiotsuIssueAccess(
      {
        store: this.store,
        ...(this.apiTransport === undefined ? {} : { apiTransport: this.apiTransport })
      },
      args
    )
  }
}

let service: MiotsuIssueService | null = null

/** The main-process issue reader; it shares the one credential store with S5B. */
export function getMiotsuIssueService(): MiotsuIssueService {
  service ??= new MiotsuIssueService({ store: getMiotsuCredentialStore() })
  return service
}

export function _resetMiotsuIssueServiceForTests(): void {
  service = null
}
