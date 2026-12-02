import type {
  MiotsuObjectiveClaim,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation
} from '../../../shared/miotsu/miotsu-objective-types'

export type MiotsuObjectiveStopReason =
  | 'revision_superseded'
  | 'graph_changed'
  | 'cancelled'
  | 'completed'
  | 'failed'
  | 'superseded'
  | 'claim_missing'
  | 'claim_foreign'
  | 'claim_inactive'

export type MiotsuObjectiveReconcile =
  | {
      ok: true
      claim: MiotsuObjectiveClaim
      phase: 'pre_start' | 'active' | 'resume'
    }
  | {
      ok: false
      reason: MiotsuObjectiveStopReason
      message: string
    }

/**
 * Compares a fresh objective read with the pinned association. A changed revision or graph
 * version, a principal cancel, a competitor's claim, or a terminal claim stops every write.
 * REQ-204/REQ-218/REQ-241/REQ-242/REQ-248.
 */
export function reconcileMiotsuObjective(
  association: MiotsuObjectiveRunAssociation,
  objective: MiotsuObjectiveRecord
): MiotsuObjectiveReconcile {
  if (
    objective.revision !== association.revision ||
    objective.document.graphVersion !== association.graphVersion
  ) {
    return stop(
      objective.revision !== association.revision ? 'revision_superseded' : 'graph_changed',
      'The objective revision or graph version advanced; this run is retired and will not write again.'
    )
  }
  if (objective.status === 'cancelled') {
    return stop('cancelled', 'The principal cancelled the objective.')
  }
  if (objective.status === 'completed') {
    return stop('completed', 'The objective is already completed.')
  }
  if (objective.status === 'failed') {
    return stop('failed', 'The objective is already failed.')
  }
  const foreignLive = objective.claims.find(
    (claim) =>
      claim.claimId !== association.claimId &&
      (claim.state === 'claimed' || claim.state === 'started' || claim.state === 'stale')
  )
  if (foreignLive !== undefined) {
    return stop(
      'claim_foreign',
      'Another claim holds this objective revision; this run will not write.'
    )
  }
  if (association.claimId === null) {
    return stop('claim_missing', 'The association has no claim id yet.')
  }
  const claim = objective.claims.find((entry) => entry.claimId === association.claimId)
  if (claim === undefined) {
    return stop('claim_missing', 'The claimed record is not present on the objective any more.')
  }
  if (
    claim.executionRef !== association.executionRef ||
    claim.revision !== association.revision ||
    claim.graphVersion !== association.graphVersion ||
    claim.branch !== association.branch ||
    (association.consumerId !== null && claim.consumerId !== association.consumerId)
  ) {
    return stop(
      'claim_foreign',
      'The live claim is not the credential, execution reference, branch and revision this run pinned.'
    )
  }
  switch (claim.state) {
    case 'claimed':
      return { ok: true, claim, phase: 'pre_start' }
    case 'started':
      return { ok: true, claim, phase: 'active' }
    case 'stale':
      return { ok: true, claim, phase: 'resume' }
    case 'superseded':
      return stop('superseded', 'The claim was superseded.')
    case 'cancelled':
      return stop('cancelled', 'The claim was cancelled.')
    case 'completed':
      return stop('completed', 'The claim completed.')
    case 'failed':
      return stop('failed', 'The claim failed.')
    case 'released':
    case 'expired':
      return stop('claim_inactive', `The claim is ${claim.state}.`)
  }
}

function stop(
  reason: MiotsuObjectiveStopReason,
  message: string
): { ok: false; reason: MiotsuObjectiveStopReason; message: string } {
  return { ok: false, reason, message }
}
