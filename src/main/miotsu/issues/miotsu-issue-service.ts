import type {
  MiotsuCredentialError,
  MiotsuSelectionArgs,
  MiotsuStoredConnection
} from '../../../shared/miotsu/miotsu-credential-types'
import type {
  MiotsuConnectionIdentity,
  MiotsuIssueCommentsResult,
  MiotsuIssueContextResult,
  MiotsuIssueGetResult,
  MiotsuIssueListResult
} from '../../../shared/miotsu/miotsu-issue-types'
import type { MiotsuApiTransport } from '../credentials/miotsu-api-client'
import type { MiotsuCredentialStore } from '../credentials/miotsu-credential-store'
import {
  resolveMiotsuTarget,
  type MiotsuConnectionLookup
} from '../credentials/miotsu-connection-target'
import { getMiotsuCredentialStore } from '../credentials/miotsu-service'
import { readMiotsuAgentContext } from './miotsu-agent-context'
import {
  listMiotsuComments,
  listMiotsuIssues,
  readMiotsuIssue,
  searchMiotsuIssues,
  type MiotsuCommentListOptions,
  type MiotsuIssueListOptions,
  type MiotsuIssueSearchOptions,
  type MiotsuReaderAccess
} from './miotsu-issue-reader'

export type MiotsuIssueGetArgs = MiotsuSelectionArgs & Readonly<{ issue: string }>

export type MiotsuIssueListArgs = MiotsuSelectionArgs & MiotsuIssueListOptions

export type MiotsuIssueSearchArgs = MiotsuSelectionArgs & MiotsuIssueSearchOptions

export type MiotsuIssueCommentsArgs = MiotsuSelectionArgs &
  MiotsuCommentListOptions &
  Readonly<{ issue: string }>

export type MiotsuIssueContextArgs = MiotsuSelectionArgs &
  Readonly<{ issue: string; project?: string }>

type Access =
  | { ok: true; access: MiotsuReaderAccess; connection: MiotsuConnectionIdentity }
  | { ok: false; error: MiotsuCredentialError }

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
  private readonly lookup: MiotsuConnectionLookup

  constructor(options: MiotsuIssueServiceOptions) {
    this.store = options.store
    this.apiTransport = options.apiTransport
    this.lookup = { store: options.store }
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

  private async open(args: MiotsuSelectionArgs): Promise<Access> {
    const target = await resolveMiotsuTarget(this.lookup, args)
    if (!target.ok) {
      return target
    }
    let token: string | null
    try {
      token = await this.store.readToken({
        installationId: target.connection.installationId,
        apiOrigin: target.connection.apiOrigin,
        account: target.connection.account
      })
    } catch {
      return {
        ok: false,
        error: {
          code: 'storage_failed',
          message: 'Kairo could not read the Miotsu token from the credential store.'
        }
      }
    }
    if (token === null) {
      return {
        ok: false,
        error: {
          code: 'credential_missing',
          message: 'Kairo has no saved token for this Miotsu connection. Connect again.'
        }
      }
    }
    return {
      ok: true,
      connection: identityOf(target.connection),
      access: {
        connection: target.connection,
        token,
        ...(this.apiTransport === undefined ? {} : { transport: this.apiTransport })
      }
    }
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

function identityOf(connection: MiotsuStoredConnection): MiotsuConnectionIdentity {
  return {
    installationId: connection.installationId,
    apiOrigin: connection.apiOrigin,
    account: connection.account
  }
}
