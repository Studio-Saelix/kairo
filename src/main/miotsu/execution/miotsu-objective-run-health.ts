import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { redactMiotsuSecretText } from '../../../shared/miotsu/miotsu-secret-redaction'
import type {
  MiotsuCredentialError,
  MiotsuStoredConnection
} from '../../../shared/miotsu/miotsu-credential-types'
import type {
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation,
  MiotsuObjectiveSelection
} from '../../../shared/miotsu/miotsu-objective-types'
import type { MiotsuObjectiveRuntime } from './miotsu-objective-service-context'

export function latestAssociation(
  db: OrchestrationDb,
  connection: Pick<MiotsuStoredConnection, 'installationId' | 'apiOrigin' | 'account'>,
  objectiveId: string
): MiotsuObjectiveRunAssociation | null {
  return db.getLatestMiotsuObjectiveRun(
    connection.installationId,
    connection.apiOrigin,
    connection.account,
    objectiveId
  )
}

export function markFailure(
  runtime: MiotsuObjectiveRuntime,
  association: MiotsuObjectiveRunAssociation,
  failure: MiotsuCredentialError
): { ok: false; error: MiotsuCredentialError } {
  const connectionState =
    failure.code === 'reauth_required' ||
    failure.code === 'insufficient_scope' ||
    failure.code === 'credential_missing' ||
    failure.code === 'credential_unreadable'
      ? 'reauth_required'
      : failure.code === 'transport' ||
          failure.code === 'server_error' ||
          failure.code === 'rate_limited'
        ? 'unreachable'
        : association.connectionState
  runtime.db.updateMiotsuObjectiveRun(association, {
    connectionState,
    lastError: redactMiotsuSecretText(failure.message)
  })
  return { ok: false, error: failure }
}

/** A credential can disappear before any connection is opened; still record the loss locally. */
export function markOpenFailure(
  runtime: MiotsuObjectiveRuntime,
  args: MiotsuObjectiveSelection & { objective: string },
  failure: MiotsuCredentialError,
  pinned?: MiotsuObjectiveRunAssociation | null
): { ok: false; error: MiotsuCredentialError } {
  const association =
    pinned ??
    (args.installationId === undefined
      ? (runtime.db
          .listActiveMiotsuObjectiveRuns()
          .find(
            (row) =>
              row.objectiveId === args.objective &&
              (args.apiOrigin === undefined || row.apiOrigin === args.apiOrigin) &&
              (args.account === undefined || row.account === args.account)
          ) ?? null)
      : runtime.db.getLatestMiotsuObjectiveRun(
          args.installationId,
          args.apiOrigin ?? '',
          args.account ?? '',
          args.objective
        ))
  if (association !== null) {
    markFailure(runtime, association, failure)
  }
  return { ok: false, error: failure }
}

export function markFailureByIdentity(
  runtime: MiotsuObjectiveRuntime,
  connection: Pick<MiotsuStoredConnection, 'installationId' | 'apiOrigin' | 'account'>,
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
    claimVersion: claim?.version ?? association.claimVersion,
    connectionState: 'retired',
    lastError: redactMiotsuSecretText(`${code}: ${message}`)
  })
}
