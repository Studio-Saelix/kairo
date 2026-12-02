import type {
  MiotsuObjectiveClaimIntent,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation
} from '../../../shared/miotsu/miotsu-objective-types'
import { redactMiotsuSecretText } from '../../../shared/miotsu/miotsu-secret-redaction'
import {
  credentialFingerprint,
  type MiotsuObjectiveOpened,
  type MiotsuObjectiveRuntime
} from './miotsu-objective-service-context'

export function promoteIntent(
  runtime: MiotsuObjectiveRuntime,
  intent: MiotsuObjectiveClaimIntent,
  objective: MiotsuObjectiveRecord,
  opened: MiotsuObjectiveOpened
): MiotsuObjectiveRunAssociation | null {
  const fingerprint = credentialFingerprint(opened.access)
  const stored = runtime.db.getMiotsuObjectiveClaimIntent(intent)
  if (
    stored === null ||
    stored.state === 'abandoned' ||
    stored.executionRef !== intent.executionRef ||
    stored.claimKey !== intent.claimKey ||
    // The intent belongs to the credential-derived consumer, not to whichever caller read it.
    stored.credentialFingerprint !== fingerprint ||
    intent.credentialFingerprint !== fingerprint
  ) {
    // A delayed response belongs to an intent that another attempt already replaced.
    return null
  }
  const already = runtime.db.getMiotsuObjectiveRun(intent)
  if (already !== null) {
    if (already.executionRef !== intent.executionRef) {
      return null
    }
    runtime.db.commitMiotsuObjectiveClaimIntent(intent, already.runId)
    return already
  }
  const association = runtime.db.adoptMiotsuObjectiveRun({
    installationId: intent.installationId,
    objectiveId: intent.objectiveId,
    revision: intent.revision,
    apiOrigin: opened.connection.apiOrigin,
    account: opened.connection.account,
    graphVersion: objective.document.graphVersion,
    principalId: objective.principalId,
    objectiveVersion: objective.version,
    objectiveStatus: objective.status,
    executionRef: intent.executionRef,
    claimKey: intent.claimKey,
    branch: intent.branch,
    repository: intent.repository,
    baseBranch: intent.baseBranch,
    executionTarget: intent.executionTarget,
    desiredOutcome: redactMiotsuSecretText(objective.desiredOutcome),
    credentialFingerprint: intent.credentialFingerprint
  })
  if (association.executionRef !== intent.executionRef) {
    return null
  }
  runtime.db.commitMiotsuObjectiveClaimIntent(intent, association.runId)
  return association
}

export function previousClaimState(
  objective: MiotsuObjectiveRecord,
  association: MiotsuObjectiveRunAssociation
): string | null {
  return (
    objective.claims.find((claim) => claim.claimId === association.claimId)?.state ??
    association.claimState
  )
}

export function sameLogicalClaim(
  next: MiotsuObjectiveRecord,
  previous: MiotsuObjectiveRecord,
  intent: MiotsuObjectiveClaimIntent,
  opened: MiotsuObjectiveOpened
): boolean {
  return (
    next.objectiveId === previous.objectiveId &&
    next.objectiveId === intent.objectiveId &&
    next.revision === previous.revision &&
    next.document.graphVersion === intent.graphVersion &&
    previous.document.graphVersion === intent.graphVersion &&
    intent.apiOrigin === opened.connection.apiOrigin &&
    intent.account === opened.connection.account &&
    intent.installationId === opened.connection.installationId &&
    intent.credentialFingerprint === credentialFingerprint(opened.access)
  )
}

export function isAmbiguousClaimFailure(failure: { code: string }): boolean {
  return (
    failure.code === 'transport' ||
    failure.code === 'server_error' ||
    failure.code === 'rate_limited' ||
    failure.code === 'invalid_response'
  )
}

export function abandonIntentForAmbiguity(
  runtime: MiotsuObjectiveRuntime,
  intent: MiotsuObjectiveClaimIntent,
  failure: { code: string },
  credentialFingerprint: string
): void {
  if (!isAmbiguousClaimFailure(failure) && intent.state === 'pending') {
    runtime.db.abandonMiotsuObjectiveClaimIntent(intent, credentialFingerprint)
  }
}

/** A late historical response may add state but may never roll the local claim backwards. */
export function progressedClaimState(
  current: MiotsuObjectiveRunAssociation['claimState'],
  next: MiotsuObjectiveRunAssociation['claimState']
): MiotsuObjectiveRunAssociation['claimState'] {
  if (current === null || next === null) {
    return next ?? current
  }
  const terminal = new Set([
    'released',
    'expired',
    'failed',
    'cancelled',
    'completed',
    'superseded'
  ])
  if (terminal.has(current)) {
    return current
  }
  if (current === 'started' && next === 'claimed') {
    return current
  }
  return next
}
