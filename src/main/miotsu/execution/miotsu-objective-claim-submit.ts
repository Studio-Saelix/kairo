import type {
  MiotsuObjectiveClaimIntent,
  MiotsuObjectiveClaimResult,
  MiotsuObjectiveRecord,
  MiotsuObjectiveRunAssociation,
  MiotsuObjectiveSelection
} from '../../../shared/miotsu/miotsu-objective-types'
import { redactMiotsuSecretText } from '../../../shared/miotsu/miotsu-secret-redaction'
import { claimMiotsuObjectiveApi, readMiotsuObjectiveApi } from './miotsu-objective-api'
import { localMiotsuWorkBranch } from '../../../shared/miotsu/miotsu-objective-branch-scope'
import { checkClaimAdmission } from './miotsu-objective-claim-admission'
import { readClaimPrerequisites } from './miotsu-objective-claim-prerequisites'
import { MiotsuClaimIntentCredentialError } from '../../runtime/orchestration/db/miotsu-objectives/miotsu-objective-lease-store'
import {
  isAmbiguousClaimFailure,
  previousClaimState,
  progressedClaimState,
  promoteIntent,
  sameLogicalClaim
} from './miotsu-objective-claim-intent-operations'
import {
  error,
  markFailure,
  credentialFingerprint,
  type MiotsuObjectiveOpened,
  type MiotsuObjectiveRuntime
} from './miotsu-objective-service-context'
export async function submitClaim(
  runtime: MiotsuObjectiveRuntime,
  opened: MiotsuObjectiveOpened,
  args: MiotsuObjectiveSelection & {
    objective: string
    branch: string
    repository?: string
    executionTarget?: 'interactive' | 'ci'
    expectedRevision?: number
    expectedGraphVersion?: string
  },
  read: { objective: MiotsuObjectiveRecord; etagVersion: number },
  intent: MiotsuObjectiveClaimIntent,
  existing: MiotsuObjectiveRunAssociation | null,
  attempt: number
): Promise<MiotsuObjectiveClaimResult> {
  const fingerprint = credentialFingerprint(opened.access)
  let claimResult = await claimMiotsuObjectiveApi(opened.access, {
    objectiveId: read.objective.objectiveId,
    ifMatchVersion: read.etagVersion,
    idempotencyKey: intent.claimKey,
    executionRef: intent.executionRef,
    branch: intent.branch,
    executionTarget: intent.executionTarget
  })
  if (!claimResult.ok && claimResult.error.rejectionCode === 'stale_revision') {
    if (args.expectedRevision !== undefined || args.expectedGraphVersion !== undefined) {
      runtime.db.abandonMiotsuObjectiveClaimIntent(intent, fingerprint)
      return error(
        'objective_state',
        'The objective advanced after this job was admitted; Kairo did not claim the new revision.',
        'revision_superseded'
      )
    }
    const reread = await readMiotsuObjectiveApi(opened.access, args.objective)
    if (!reread.ok) {
      return existing === null ? reread : markFailure(runtime, existing, reread.error)
    }
    if (!sameLogicalClaim(reread.objective, read.objective, intent, opened)) {
      if (intent.state === 'pending') {
        runtime.db.abandonMiotsuObjectiveClaimIntent(intent, fingerprint)
      }
      if (attempt >= 1) {
        return error(
          'objective_state',
          'The objective kept advancing while Kairo tried to claim it; re-read and claim again.',
          'revision_superseded'
        )
      }
      // A revised objective needs fresh admission and its own Run. REQ-204/REQ-241.
      return claimRevision(runtime, opened, args, reread, attempt + 1)
    }
    claimResult = await claimMiotsuObjectiveApi(opened.access, {
      objectiveId: reread.objective.objectiveId,
      ifMatchVersion: reread.etagVersion,
      idempotencyKey: intent.claimKey,
      executionRef: intent.executionRef,
      branch: intent.branch,
      executionTarget: intent.executionTarget
    })
  }
  if (!claimResult.ok) {
    if (!isAmbiguousClaimFailure(claimResult.error)) {
      runtime.db.abandonMiotsuObjectiveClaimIntent(intent, fingerprint)
      if (existing !== null) {
        markFailure(runtime, existing, claimResult.error)
      }
    }
    return claimResult
  }
  const claim = claimResult.objective.claims.find((entry) => entry.claimId === claimResult.claimId)
  if (
    claim === undefined ||
    claim.executionRef !== intent.executionRef ||
    claim.revision !== intent.revision ||
    claim.graphVersion !== intent.graphVersion ||
    localMiotsuWorkBranch(claim.branch) !== intent.branch ||
    claim.executionTarget !== intent.executionTarget ||
    claimResult.objective.objectiveId !== intent.objectiveId
  ) {
    runtime.db.abandonMiotsuObjectiveClaimIntent(intent, fingerprint)
    return error(
      'invalid_response',
      'The Miotsu claim response does not belong to this execution reference, branch and revision.'
    )
  }
  const association = promoteIntent(runtime, intent, read.objective, opened)
  if (association === null) {
    return error(
      'objective_state',
      'This revision is already owned by a different execution reference; Kairo will not adopt it.',
      'execution_ref_conflict'
    )
  }
  // A historical claim response must never move local authority backwards. Re-read and condition
  // the update on the claim and version this run already holds. REQ-204.
  const fresh = await readMiotsuObjectiveApi(opened.access, args.objective)
  const currentClaim = fresh.ok
    ? fresh.objective.claims.find((entry) => entry.claimId === claim.claimId)
    : undefined
  const state = progressedClaimState(association.claimState, currentClaim?.state ?? claim.state)
  const claimVersion = Math.max(
    association.claimVersion ?? 0,
    currentClaim?.version ?? claim.version
  )
  const updated = runtime.db.updateMiotsuObjectiveRunIfClaim(
    intent,
    { claimId: association.claimId, claimVersion: association.claimVersion },
    {
      claimId: claim.claimId,
      claimVersion,
      claimState: state,
      consumerId: claim.consumerId,
      ...(fresh.ok
        ? {
            objectiveVersion: Math.max(association.objectiveVersion, fresh.etagVersion),
            objectiveStatus: fresh.objective.status,
            connectionState: 'connected' as const,
            lastSuccessfulSyncAt: new Date().toISOString(),
            lastError: null
          }
        : {})
    }
  )
  return {
    ok: true,
    association: updated ?? association,
    objective: fresh.ok ? fresh.objective : claimResult.objective,
    claimId: claim.claimId,
    replayed: claimResult.replayed
  }
}
export async function claimRevision(
  runtime: MiotsuObjectiveRuntime,
  opened: MiotsuObjectiveOpened,
  args: MiotsuObjectiveSelection & {
    objective: string
    branch: string
    repository?: string
    executionTarget?: 'interactive' | 'ci'
    expectedRevision?: number
    expectedGraphVersion?: string
  },
  read: { objective: MiotsuObjectiveRecord; etagVersion: number },
  attempt: number
): Promise<MiotsuObjectiveClaimResult> {
  if (read.objective.objectiveId !== args.objective) {
    return error('invalid_response', 'Miotsu returned a different objective than requested.')
  }
  if (
    (args.expectedRevision !== undefined && read.objective.revision < args.expectedRevision) ||
    (args.expectedGraphVersion !== undefined &&
      read.objective.document.graphVersion !== args.expectedGraphVersion)
  ) {
    return error(
      'objective_state',
      'The objective moved backwards after admission; Kairo did not claim it.',
      'revision_superseded'
    )
  }
  const branch = localMiotsuWorkBranch(redactMiotsuSecretText(args.branch))
  if (branch.length === 0) {
    return error('invalid_request', 'The claim branch is empty after secret filtering.')
  }
  const admission = checkClaimAdmission(
    read.objective,
    branch,
    args.executionTarget,
    args.repository,
    runtime.executionCapabilities
  )
  if (!admission.ok) {
    return error(admission.code, admission.message, admission.detail)
  }
  const prerequisites = readClaimPrerequisites(runtime, opened, args, read.objective)
  if (!prerequisites.ok) {
    return error(prerequisites.code, prerequisites.message, prerequisites.detail)
  }
  const { fingerprint, key, existing } = prerequisites
  let intent: MiotsuObjectiveClaimIntent
  try {
    intent = runtime.db.beginMiotsuObjectiveClaimIntent({
      ...key,
      graphVersion: read.objective.document.graphVersion,
      executionRef: existing?.executionRef ?? runtime.createExecutionRef(),
      claimKey: existing?.claimKey ?? runtime.createKey(),
      branch,
      repository: admission.repository.repositoryRef,
      baseBranch: admission.repository.baseBranch,
      executionTarget: admission.executionTarget,
      credentialFingerprint: fingerprint
    })
  } catch (cause) {
    if (cause instanceof MiotsuClaimIntentCredentialError) {
      return error('objective_state', cause.message, 'connection_mismatch')
    }
    throw cause
  }
  if (existing !== null) {
    const previousState = previousClaimState(read.objective, existing)
    if (
      previousState !== null &&
      previousState !== 'claimed' &&
      previousState !== 'started' &&
      previousState !== 'stale'
    ) {
      if (previousState !== 'released' && previousState !== 'expired') {
        return error(
          'objective_state',
          `The previous claim is ${previousState}; a released or expired claim is the only pre-start retry.`,
          previousState
        )
      }
      const rotated = runtime.db.updateMiotsuObjectiveRun(key, {
        claimId: null,
        claimKey: runtime.createKey(),
        claimState: null,
        claimVersion: null
      })
      if (rotated !== null) {
        try {
          const refreshed = runtime.db.beginMiotsuObjectiveClaimIntent({
            ...key,
            graphVersion: read.objective.document.graphVersion,
            executionRef: rotated.executionRef,
            claimKey: rotated.claimKey,
            branch: rotated.branch,
            repository: rotated.repository,
            baseBranch: rotated.baseBranch,
            executionTarget: rotated.executionTarget,
            credentialFingerprint: fingerprint
          })
          return await submitClaim(runtime, opened, args, read, refreshed, rotated, attempt)
        } catch (beginError) {
          if (beginError instanceof MiotsuClaimIntentCredentialError) {
            return error('objective_state', beginError.message, 'connection_mismatch')
          }
          throw beginError
        }
      }
    }
  }
  return submitClaim(runtime, opened, args, read, intent, existing, attempt)
}
