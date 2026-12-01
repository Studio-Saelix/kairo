import type { MiotsuConnectionStatus } from './miotsu-credential-types'
import { evaluateMiotsuCapabilities } from './miotsu-capabilities'

/** The task-page actions a Miotsu connection can advertise. REQ-118. */
export type MiotsuTaskAction =
  | 'readIssues'
  | 'readIssue'
  | 'searchIssues'
  | 'readComments'
  | 'createIssue'
  | 'comment'
  | 'transition'
  | 'linkPullRequest'

const ACTION_CAPABILITIES: Readonly<Record<MiotsuTaskAction, string>> = {
  readIssues: 'issues.list',
  readIssue: 'issues.read',
  searchIssues: 'issues.search',
  readComments: 'comments.read',
  createIssue: 'issues.create',
  comment: 'comments.create',
  transition: 'issues.transition',
  linkPullRequest: 'pullRequests.link'
}

/** Read actions only need the verified project scope; writes name their own token scope. */
const WRITE_SCOPES: Readonly<Record<MiotsuTaskAction, string>> = {
  readIssues: 'issue:read',
  readIssue: 'issue:read',
  searchIssues: 'issue:read',
  readComments: 'comment:read',
  createIssue: 'issue:create',
  comment: 'comment:create',
  transition: 'issue:transition',
  linkPullRequest: 'pull-request:link'
}

const WRITE_SCOPE_SET: ReadonlySet<string> = new Set([
  'issue:create',
  'issue:transition',
  'comment:create',
  'pull-request:link'
])

export type MiotsuActionBlockedReason =
  | 'credential-missing'
  | 'not-verified'
  | 'capability-deferred'
  | 'capability-not-advertised'
  | 'scope-not-granted'

export type MiotsuActionAvailability =
  | { available: true; capability: string }
  | {
      available: false
      reason: MiotsuActionBlockedReason
      capability: string
      /** The token scope the action needs, when the action is a write. */
      requiredScope: string | null
    }

/**
 * An action appears only when the instance advertises a capability Kairo implements and the token
 * has been verified. A connection that records its write scopes must also hold the action's scope;
 * v1 verification only proves the read scope, so an otherwise verified token is gated by the
 * advertised capability and any 403 the server returns is shown as a scope error. REQ-018/REQ-115.
 */
export function resolveMiotsuActionAvailability(
  status: Pick<
    MiotsuConnectionStatus,
    'scopes' | 'capabilities' | 'lastVerifiedAt' | 'credentialPresent'
  >,
  action: MiotsuTaskAction
): MiotsuActionAvailability {
  const capability = ACTION_CAPABILITIES[action]
  const requiredScope = WRITE_SCOPE_SET.has(WRITE_SCOPES[action]) ? WRITE_SCOPES[action] : null
  if (!status.credentialPresent) {
    return { available: false, reason: 'credential-missing', capability, requiredScope }
  }
  if (status.lastVerifiedAt === null) {
    return { available: false, reason: 'not-verified', capability, requiredScope }
  }
  const decision = evaluateMiotsuCapabilities(status.capabilities)
  const enabled = decision.enabled.some((entry) => entry.name === capability)
  if (!enabled) {
    const deferred = decision.refused.some(
      (entry) => entry.name === capability && entry.reason === 'deferred'
    )
    return {
      available: false,
      reason: deferred ? 'capability-deferred' : 'capability-not-advertised',
      capability,
      requiredScope
    }
  }
  const provenWriteScopes = status.scopes.filter((scope) => WRITE_SCOPE_SET.has(scope))
  if (
    requiredScope !== null &&
    provenWriteScopes.length > 0 &&
    !status.scopes.includes(requiredScope)
  ) {
    return { available: false, reason: 'scope-not-granted', capability, requiredScope }
  }
  return { available: true, capability }
}
