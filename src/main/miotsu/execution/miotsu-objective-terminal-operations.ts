import type {
  MiotsuObjectiveClaim,
  MiotsuObjectiveFailResult,
  MiotsuObjectiveRecord,
  MiotsuObjectiveReleaseResult,
  MiotsuObjectiveRunAssociation,
  MiotsuObjectiveSelection
} from '../../../shared/miotsu/miotsu-objective-types'
import { redactMiotsuSecretText } from '../../../shared/miotsu/miotsu-secret-redaction'
import { readMiotsuObjectiveApi } from './miotsu-objective-api'
import {
  failMiotsuObjectiveClaimApi,
  releaseMiotsuObjectiveClaimApi
} from './miotsu-objective-write-api'
import { reconcileMiotsuObjective } from './miotsu-objective-reconcile'
import { revokeForCredentialChange } from './miotsu-objective-intake-operations'
import {
  connectionMatches,
  error,
  executionCancelled,
  markFailure,
  markOpenFailure,
  markStopped,
  openMiotsuObjective,
  pinnedAssociation,
  reconRejection,
  resolvedOwnerId,
  selectionOf,
  type MiotsuObjectiveOpened,
  type MiotsuObjectiveRuntime
} from './miotsu-objective-service-context'

/** Releases a pre-start claim; the revision was never consumed and stays available. */
export async function releaseObjectiveClaim(
  runtime: MiotsuObjectiveRuntime,
  args: MiotsuObjectiveSelection & { objective: string; runId: string; reason: string }
): Promise<MiotsuObjectiveReleaseResult> {
  return terminalClaim(runtime, args, 'release')
}

/** Explicitly fails a started claim with the current ETag and exact tuple. */
export async function failObjectiveClaim(
  runtime: MiotsuObjectiveRuntime,
  args: MiotsuObjectiveSelection & { objective: string; runId: string; reason: string }
): Promise<MiotsuObjectiveFailResult> {
  return terminalClaim(runtime, args, 'fail')
}

async function terminalClaim(
  runtime: MiotsuObjectiveRuntime,
  args: MiotsuObjectiveSelection & { objective: string; runId: string; reason: string },
  operation: 'release' | 'fail'
): Promise<MiotsuObjectiveReleaseResult | MiotsuObjectiveFailResult> {
  const pinned = pinnedAssociation(runtime, args, args.objective, args.runId)
  if (pinned === null) {
    return error('objective_state', 'That Run does not own this objective.', 'run_mismatch')
  }
  const opened = await openMiotsuObjective(runtime, selectionOf(pinned), 'claim')
  if (!opened.ok) {
    return markOpenFailure(runtime, args, opened.error, pinned)
  }
  const read = await readMiotsuObjectiveApi(opened.access, args.objective)
  if (!read.ok) {
    return markFailure(runtime, pinned, read.error)
  }
  if (!connectionMatches(pinned, opened.connection, opened.access)) {
    return revokeForCredentialChange(runtime, pinned)
  }
  if (operation === 'fail' && executionCancelled(runtime.db, pinned)) {
    return error(
      'objective_state',
      'The objective execution was cancelled locally; the claim is not failed remotely.',
      'execution_cancelled'
    )
  }
  const reconciled = reconcileMiotsuObjective(pinned, read.objective)
  const claim = read.objective.claims.find((entry) => entry.claimId === pinned.claimId)
  const targetState = operation === 'release' ? 'released' : 'failed'
  if (!reconciled.ok) {
    const repeatable =
      claim !== undefined &&
      claim.state === targetState &&
      sameClaimTuple(pinned, read.objective, claim)
    if (!repeatable) {
      markStopped(
        runtime,
        pinned,
        read.objective,
        reconRejection(reconciled.reason),
        reconciled.message
      )
      return error('objective_state', reconciled.message, reconciled.reason)
    }
  } else if (operation === 'release' && reconciled.phase !== 'pre_start') {
    return error(
      'objective_state',
      'Only a claimed-but-not-started claim may be released; fail a started claim instead.',
      'inactive_claim'
    )
  } else if (operation === 'fail' && reconciled.phase !== 'active') {
    return error('objective_state', 'Only a started claim may fail.', 'inactive_claim')
  }
  if (claim === undefined && pinned.claimId === null) {
    return error('objective_state', 'The claim is not present on the objective.', 'inactive_claim')
  }
  const claimId = claim?.claimId ?? pinned.claimId
  if (claimId === null) {
    return error('objective_state', 'The claim is not present on the objective.', 'inactive_claim')
  }
  const reason = redactMiotsuSecretText(args.reason)
  const written = await writeTerminal(opened, pinned, read.etagVersion, claimId, operation, reason)
  if (!written.ok) {
    markFailure(runtime, pinned, written.error)
    return written
  }
  return finishTerminal(runtime, pinned, written.objective, written.etagVersion, operation)
}

async function writeTerminal(
  opened: MiotsuObjectiveOpened,
  association: MiotsuObjectiveRunAssociation,
  etagVersion: number,
  claimId: string,
  operation: 'release' | 'fail',
  reason: string
): Promise<Awaited<ReturnType<typeof releaseMiotsuObjectiveClaimApi>>> {
  const input = {
    objectiveId: association.objectiveId,
    claimId,
    ifMatchVersion: etagVersion,
    revision: association.revision,
    graphVersion: association.graphVersion,
    executionRef: association.executionRef,
    reason
  }
  return operation === 'release'
    ? releaseMiotsuObjectiveClaimApi(opened.access, input)
    : failMiotsuObjectiveClaimApi(opened.access, input)
}

function finishTerminal(
  runtime: MiotsuObjectiveRuntime,
  association: MiotsuObjectiveRunAssociation,
  objective: MiotsuObjectiveRecord,
  etagVersion: number | null,
  operation: 'release' | 'fail'
): MiotsuObjectiveReleaseResult | MiotsuObjectiveFailResult {
  const claim = objective.claims.find((entry) => entry.claimId === association.claimId)
  const updated = runtime.db.updateMiotsuObjectiveRun(association, {
    objectiveVersion: etagVersion ?? objective.version,
    objectiveStatus: objective.status,
    claimState: claim?.state ?? (operation === 'release' ? 'released' : 'failed'),
    claimVersion: claim?.version ?? association.claimVersion,
    connectionState: operation === 'release' ? 'connected' : 'retired',
    lastSuccessfulSyncAt: new Date().toISOString(),
    lastError: null
  })
  runtime.db.releaseMiotsuObjectiveLease({
    ...association,
    ownerId: resolvedOwnerId(runtime, association)
  })
  return { ok: true, association: updated ?? association, objective }
}

function sameClaimTuple(
  association: MiotsuObjectiveRunAssociation,
  objective: MiotsuObjectiveRecord,
  claim: MiotsuObjectiveClaim
): boolean {
  return (
    objective.revision === association.revision &&
    objective.document.graphVersion === association.graphVersion &&
    claim.claimId === association.claimId &&
    claim.revision === association.revision &&
    claim.graphVersion === association.graphVersion &&
    claim.branch === association.branch &&
    claim.executionRef === association.executionRef &&
    (association.consumerId === null || claim.consumerId === association.consumerId)
  )
}
