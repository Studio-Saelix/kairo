import type {
  MiotsuObjectiveRecord,
  MiotsuObjectiveStatus
} from '../../../../../shared/miotsu/miotsu-objective-types'
import type { MiotsuPushReceivedObjective } from '../../../../../shared/miotsu/miotsu-push-types'
import type { MiotsuBuildStatus } from '../../../../../shared/miotsu/miotsu-build-types'

export type MiotsuObjectiveDelivery = Readonly<{
  deliveryId: string
  displayName: string
}>

export type MiotsuObjectiveListedRow = Readonly<{
  objective: MiotsuObjectiveRecord
  pushed: MiotsuPushReceivedObjective | null
  build: MiotsuBuildStatus | null
  addressee: string | null
}>

export type MiotsuObjectiveDeliveredRow = Readonly<{
  objective: MiotsuPushReceivedObjective
  build: MiotsuBuildStatus | null
  addressee: string | null
}>

/**
 * Merges a push record over the listed objective so a cancel or status frame is visible without a
 * reload. A pushed record never downgrades a terminal row, and an older revision is ignored.
 */
export function mergeMiotsuObjectiveRows(
  objectives: readonly MiotsuObjectiveRecord[],
  received: readonly MiotsuPushReceivedObjective[],
  builds: readonly MiotsuBuildStatus[],
  delivery: MiotsuObjectiveDelivery | null
): {
  listed: readonly MiotsuObjectiveListedRow[]
  delivered: readonly MiotsuObjectiveDeliveredRow[]
} {
  const byId = new Map(received.map((record) => [record.objectiveId, record]))
  const buildById = new Map<string, MiotsuBuildStatus>()
  for (const build of builds) {
    const current = buildById.get(build.objectiveId)
    if (current === undefined || build.revision > current.revision) {
      buildById.set(build.objectiveId, build)
    }
  }
  const listed = objectives.map((objective) => {
    const pushed = byId.get(objective.objectiveId) ?? null
    return {
      objective: applyPushedStatus(objective, pushed),
      pushed,
      build: buildOf(buildById.get(objective.objectiveId), objective.revision),
      addressee: addresseeOf(objective, delivery)
    }
  })
  const listedIds = new Set(objectives.map((objective) => objective.objectiveId))
  const delivered = received
    .filter((record) => !listedIds.has(record.objectiveId))
    .slice(0, 5)
    .map((objective) => ({
      objective,
      build: buildOf(buildById.get(objective.objectiveId), objective.revision),
      addressee: addresseeOf(objective, delivery)
    }))
  return { listed, delivered }
}

function buildOf(build: MiotsuBuildStatus | undefined, revision: number): MiotsuBuildStatus | null {
  return build !== undefined && build.revision >= revision ? build : null
}

function applyPushedStatus(
  objective: MiotsuObjectiveRecord,
  pushed: MiotsuPushReceivedObjective | null
): MiotsuObjectiveRecord {
  if (pushed === null || pushed.revision < objective.revision) {
    return objective
  }
  if (isTerminal(objective.status) && !isTerminal(pushed.status)) {
    return objective
  }
  return pushed.status === objective.status ? objective : { ...objective, status: pushed.status }
}

function addresseeOf(
  objective: Readonly<{ deliveryId?: string; deliveryName?: string }>,
  delivery: MiotsuObjectiveDelivery | null
): string | null {
  if (objective.deliveryName !== undefined && objective.deliveryName.length > 0) {
    return objective.deliveryName
  }
  if (
    delivery !== null &&
    objective.deliveryId !== undefined &&
    objective.deliveryId === delivery.deliveryId
  ) {
    return delivery.displayName
  }
  return null
}

function isTerminal(status: MiotsuObjectiveStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled'
}
