import { createHash } from 'node:crypto'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { MiotsuApiTransport } from '../credentials/miotsu-api-client'
import type { MiotsuCredentialStore } from '../credentials/miotsu-credential-store'
import { toMiotsuConnectionStatus } from '../credentials/miotsu-connection-records'
import type { MiotsuObjectiveExecutionCapabilities } from './miotsu-objective-execution-constraints'
import { openMiotsuIssueAccess } from '../issues/miotsu-issue-access'
import type { MiotsuReaderAccess } from '../issues/miotsu-issue-reference'
import {
  resolveMiotsuExecutionAvailability,
  type MiotsuExecutionAvailability
} from '../../../shared/miotsu/miotsu-execution-availability'
import type {
  MiotsuCredentialError,
  MiotsuStoredConnection
} from '../../../shared/miotsu/miotsu-credential-types'
import type {
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation,
  MiotsuObjectiveSelection
} from '../../../shared/miotsu/miotsu-objective-types'
import type { ObjectiveIssueTransitionResult } from './miotsu-objective-issue-transition'

export type MiotsuObjectiveRuntime = Readonly<{
  store: MiotsuCredentialStore
  db: OrchestrationDb
  apiTransport?: MiotsuApiTransport
  /** One process's execution-owner identity; a restart reuses the durable owner it stored. */
  ownerId: string
  ownerIdExplicit: boolean
  /** What the selected executor can actually enforce; a claim is refused when a constraint is missing. */
  executionCapabilities: MiotsuObjectiveExecutionCapabilities
  createExecutionRef: () => string
  createKey: () => string
  /** Creates the objective's Tasks and gates once the claim is started; never a second Run. */
  bindExecution?: (
    association: MiotsuObjectiveRunAssociation,
    objective: MiotsuObjectiveRecord
  ) => unknown
  /** Advances gates and dispatch after a status read; the scheduler calls this, not a new loop. */
  advanceExecution?: (
    association: MiotsuObjectiveRunAssociation,
    objective: MiotsuObjectiveRecord
  ) => Promise<unknown>
  /** Transitions a completed issue with the completion's own credential; injectable for tests. */
  transitionIssue?: (input: {
    access: MiotsuReaderAccess
    issueId: number
    principalId: string
  }) => Promise<ObjectiveIssueTransitionResult>
}>

export type MiotsuObjectiveOpened = {
  ok: true
  access: MiotsuReaderAccess
  connection: MiotsuStoredConnection
  availability: Extract<MiotsuExecutionAvailability, { available: true }>
}

export type MiotsuObjectiveOpenedResult =
  | MiotsuObjectiveOpened
  | { ok: false; error: MiotsuCredentialError }

export type ExecutionScope = 'read' | 'claim' | 'status' | 'complete' | 'evidence'

export async function openMiotsuObjective(
  runtime: MiotsuObjectiveRuntime,
  args: MiotsuObjectiveSelection,
  scope: ExecutionScope
): Promise<MiotsuObjectiveOpenedResult> {
  const opened = await openMiotsuIssueAccess(
    {
      store: runtime.store,
      ...(runtime.apiTransport === undefined ? {} : { apiTransport: runtime.apiTransport })
    },
    args
  )
  if (!opened.ok) {
    return opened
  }
  const status = toMiotsuConnectionStatus(opened.access.connection, true)
  const availability = resolveMiotsuExecutionAvailability(status)
  if (!availability.available) {
    return unavailable(availability)
  }
  const allowed =
    scope === 'read'
      ? availability.read
      : scope === 'complete'
        ? availability.complete
        : availability[scope]
  if (!allowed) {
    return error(
      'insufficient_scope',
      `The Miotsu token does not grant the scope this ${scope} operation needs.`,
      `scope_not_granted:${scope}`
    )
  }
  return {
    ok: true,
    access: opened.access,
    connection: opened.access.connection,
    availability
  }
}

export {
  latestAssociation,
  markFailure,
  markFailureByIdentity,
  markOpenFailure,
  markStopped
} from './miotsu-objective-run-health'
export {
  observeAssociation,
  pinnedAssociation,
  resolvedOwnerId,
  selectionOf
} from './miotsu-objective-run-selection'

/** A locally cancelled association performs no further Miotsu writes, even before its lease lapses. */
export function executionCancelled(
  db: OrchestrationDb,
  association: MiotsuObjectiveRunAssociation
): boolean {
  return (
    db.getMiotsuObjectiveExecutionControl({
      installationId: association.installationId,
      apiOrigin: association.apiOrigin,
      account: association.account,
      objectiveId: association.objectiveId,
      revision: association.revision
    })?.cancelled ?? false
  )
}

/**
 * Resolves the Run a work report names. A caller may not write through the latest association:
 * the Run id is the work identity and must exist for this objective and connection.
 */
export function associationForRun(
  runtime: MiotsuObjectiveRuntime,
  connection: MiotsuStoredConnection,
  objectiveId: string,
  runId: string
): MiotsuObjectiveRunAssociation | null {
  const association = runtime.db.getMiotsuObjectiveRunByRunId(runId)
  if (association === null || association.objectiveId !== objectiveId) {
    return null
  }
  if (
    association.installationId !== connection.installationId ||
    association.apiOrigin !== connection.apiOrigin ||
    association.account !== connection.account
  ) {
    return null
  }
  return association
}

/** A local digest of the credential, used only to detect a switched token. */
export function credentialFingerprint(access: { token: string }): string {
  return createHash('sha256').update(access.token).digest('hex')
}

export function connectionMatches(
  association: MiotsuObjectiveRunAssociation,
  connection: MiotsuStoredConnection,
  access: { token: string }
): boolean {
  return (
    association.installationId === connection.installationId &&
    association.apiOrigin === connection.apiOrigin &&
    association.account === connection.account &&
    association.credentialFingerprint === credentialFingerprint(access)
  )
}

export function error(
  code: MiotsuCredentialError['code'],
  message: string,
  detail?: string
): { ok: false; error: MiotsuCredentialError } {
  return { ok: false, error: { code, message, ...(detail === undefined ? {} : { detail }) } }
}

export function invalidResponse(operation: string): {
  ok: false
  error: MiotsuCredentialError
} {
  return error(
    'invalid_response',
    `The Miotsu API did not return the page the ${operation} operation requires.`
  )
}

export function identityOf(connection: MiotsuStoredConnection): {
  installationId: string
  apiOrigin: string
  account: string
} {
  return {
    installationId: connection.installationId,
    apiOrigin: connection.apiOrigin,
    account: connection.account
  }
}

export function reconRejection(reason: string): string {
  return reason === 'revision_superseded' ? 'stale_revision' : reason
}

function unavailable(availability: Extract<MiotsuExecutionAvailability, { available: false }>): {
  ok: false
  error: MiotsuCredentialError
} {
  const detail =
    availability.reason === 'capability-missing'
      ? `missing_capability:${availability.missingCapability ?? 'unknown'}`
      : availability.reason
  const message =
    availability.reason === 'profile-missing'
      ? 'Miotsu does not advertise the Execution Profile, so Kairo delegation is disabled.'
      : availability.reason === 'profile-version-unsupported'
        ? 'Miotsu advertises an execution profile version Kairo does not implement.'
        : availability.reason === 'capability-missing'
          ? `Miotsu does not advertise ${availability.missingCapability}, so Kairo delegation is disabled.`
          : availability.reason === 'credential-missing'
            ? 'Kairo has no saved Miotsu token; connect again.'
            : 'The Miotsu token has not been verified; verify the connection first.'
  return error('execution_unavailable', message, detail)
}
