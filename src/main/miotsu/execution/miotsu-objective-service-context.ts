import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { MiotsuApiTransport } from '../credentials/miotsu-api-client'
import type { MiotsuCredentialStore } from '../credentials/miotsu-credential-store'
import { toMiotsuConnectionStatus } from '../credentials/miotsu-connection-records'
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

export type MiotsuObjectiveRuntime = Readonly<{
  store: MiotsuCredentialStore
  db: OrchestrationDb
  apiTransport?: MiotsuApiTransport
  createExecutionRef: () => string
  createKey: () => string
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

export function latestAssociation(
  db: OrchestrationDb,
  connection: Pick<MiotsuStoredConnection, 'installationId'>,
  objectiveId: string
): MiotsuObjectiveRunAssociation | null {
  return db.getLatestMiotsuObjectiveRun(connection.installationId, objectiveId)
}

export function markFailure(
  runtime: MiotsuObjectiveRuntime,
  association: MiotsuObjectiveRunAssociation,
  failure: MiotsuCredentialError
): { ok: false; error: MiotsuCredentialError } {
  const connectionState =
    failure.code === 'reauth_required' || failure.code === 'insufficient_scope'
      ? 'reauth_required'
      : failure.code === 'transport' ||
          failure.code === 'server_error' ||
          failure.code === 'rate_limited'
        ? 'unreachable'
        : association.connectionState
  runtime.db.updateMiotsuObjectiveRun(association, {
    connectionState,
    lastError: failure.message
  })
  return { ok: false, error: failure }
}

export function markFailureByIdentity(
  runtime: MiotsuObjectiveRuntime,
  connection: Pick<MiotsuStoredConnection, 'installationId'>,
  objectiveId: string,
  failure: MiotsuCredentialError
): { ok: false; error: MiotsuCredentialError } {
  const association = latestAssociation(runtime.db, connection, objectiveId)
  if (association === null) {
    return { ok: false, error: failure }
  }
  return markFailure(runtime, association, failure)
}

export function markStopped(
  runtime: MiotsuObjectiveRuntime,
  association: MiotsuObjectiveRunAssociation,
  objective: MiotsuObjectiveRecord,
  code: string,
  message: string
): void {
  const claim = objective.claims.find((entry) => entry.claimId === association.claimId)
  runtime.db.updateMiotsuObjectiveRun(association, {
    objectiveVersion: objective.version,
    objectiveStatus: objective.status,
    claimState: claim?.state ?? association.claimState,
    connectionState: 'retired',
    lastError: `${code}: ${message}`
  })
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
