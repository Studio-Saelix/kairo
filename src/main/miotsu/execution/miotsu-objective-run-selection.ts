import type {
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation,
  MiotsuObjectiveSelection
} from '../../../shared/miotsu/miotsu-objective-types'
import type { MiotsuObjectiveRuntime } from './miotsu-objective-service-context'

/** Resolves the exact pinned Run before any failure can be written locally. */
export function pinnedAssociation(
  runtime: MiotsuObjectiveRuntime,
  args: MiotsuObjectiveSelection,
  objectiveId: string,
  runId: string
): MiotsuObjectiveRunAssociation | null {
  const association = runtime.db.getMiotsuObjectiveRunByRunId(runId)
  if (
    association === null ||
    association.objectiveId !== objectiveId ||
    (args.installationId !== undefined && args.installationId !== association.installationId) ||
    (args.apiOrigin !== undefined && args.apiOrigin !== association.apiOrigin) ||
    (args.account !== undefined && args.account !== association.account)
  ) {
    return null
  }
  return association
}

export function selectionOf(
  association: MiotsuObjectiveRunAssociation
): Required<MiotsuObjectiveSelection> {
  return {
    installationId: association.installationId,
    apiOrigin: association.apiOrigin,
    account: association.account
  }
}

/** A restart reuses the owner the Run stored; an explicit owner always wins. */
export function resolvedOwnerId(
  runtime: MiotsuObjectiveRuntime,
  association: MiotsuObjectiveRunAssociation
): string {
  return runtime.ownerIdExplicit
    ? runtime.ownerId
    : (association.executionOwnerId ?? runtime.ownerId)
}

/** Persists what a fresh authoritative read showed, even when the write is then refused. */
export function observeAssociation(
  runtime: MiotsuObjectiveRuntime,
  association: MiotsuObjectiveRunAssociation,
  objective: MiotsuObjectiveRecord
): void {
  const claim = objective.claims.find((entry) => entry.claimId === association.claimId)
  runtime.db.updateMiotsuObjectiveRun(association, {
    objectiveVersion: objective.version,
    objectiveStatus: objective.status,
    ...(claim === undefined
      ? {}
      : {
          claimState: claim.state,
          claimVersion: claim.version,
          consumerId: claim.consumerId
        })
  })
}
