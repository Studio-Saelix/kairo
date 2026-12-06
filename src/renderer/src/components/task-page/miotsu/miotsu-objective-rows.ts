import type {
  MiotsuObjectiveRecord,
  MiotsuObjectiveStatus
} from '../../../../../shared/miotsu/miotsu-objective-types'
import type { MiotsuPushReceivedObjective } from '../../../../../shared/miotsu/miotsu-push-types'

export type MiotsuObjectiveDelivery = Readonly<{
  deliveryId: string
  displayName: string
}>

export type MiotsuObjectiveListedRow = Readonly<{
  objective: MiotsuObjectiveRecord
  pushed: MiotsuPushReceivedObjective | null
  addressee: string | null
}>

export type MiotsuObjectiveDeliveredRow = Readonly<{
  objective: MiotsuPushReceivedObjective
  addressee: string | null
}>

/**
 * Merges a push record over the listed objective so a cancel or status frame is visible without a
 * reload. A pushed record never downgrades a terminal row, and an older revision is ignored.
 */
export function mergeMiotsuObjectiveRows(
  objectives: readonly MiotsuObjectiveRecord[],
  received: readonly MiotsuPushReceivedObjective[],
  delivery: MiotsuObjectiveDelivery | null
): {
  listed: readonly MiotsuObjectiveListedRow[]
  delivered: readonly MiotsuObjectiveDeliveredRow[]
} {
  const byId = new Map(received.map((record) => [record.objectiveId, record]))
  const listed = objectives.map((objective) => {
    const pushed = byId.get(objective.objectiveId) ?? null
    return {
      objective: applyPushedStatus(objective, pushed),
      pushed,
      addressee: addresseeOf(objective, delivery)
    }
  })
  const listedIds = new Set(objectives.map((objective) => objective.objectiveId))
  const delivered = received
    .filter((record) => !listedIds.has(record.objectiveId))
    .slice(0, 5)
    .map((objective) => ({ objective, addressee: addresseeOf(objective, delivery) }))
  return { listed, delivered }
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
