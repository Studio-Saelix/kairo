import type {
  MiotsuObjectiveClaim,
  MiotsuObjectiveClaimState,
  MiotsuObjectiveExecutionTarget
} from '../../../shared/miotsu/miotsu-objective-types'
import { localMiotsuWorkBranch } from '../../../shared/miotsu/miotsu-objective-branch-scope'
import {
  boundedText,
  identifier,
  isRecord,
  optionalBoundedText,
  optionalTimestamp,
  positiveInteger,
  textIn,
  timestamp
} from './miotsu-objective-model-values'

const CLAIM_STATES: ReadonlySet<string> = new Set([
  'claimed',
  'started',
  'stale',
  'released',
  'expired',
  'failed',
  'cancelled',
  'completed',
  'superseded'
])

const EXECUTION_TARGETS: ReadonlySet<string> = new Set(['interactive', 'ci'])

export function parseMiotsuObjectiveClaim(value: unknown): MiotsuObjectiveClaim | null {
  if (!isRecord(value)) {
    return null
  }
  const claimId = identifier(value.claimId)
  const objectiveId = identifier(value.objectiveId)
  const revision = positiveInteger(value.revision)
  const graphVersion = boundedText(value.graphVersion, 200)
  const consumerId = boundedText(value.consumerId, 300)
  const executionRef = boundedText(value.executionRef, 500)
  const branch = boundedText(value.branch, 300)
  const executionTarget = textIn<MiotsuObjectiveExecutionTarget>(
    value.executionTarget,
    EXECUTION_TARGETS
  )
  const state = textIn<MiotsuObjectiveClaimState>(value.state, CLAIM_STATES)
  const claimedAt = timestamp(value.claimedAt)
  const expiresAt = timestamp(value.expiresAt)
  const version = positiveInteger(value.version)
  if (
    claimId === null ||
    objectiveId === null ||
    revision === null ||
    graphVersion === null ||
    consumerId === null ||
    executionRef === null ||
    branch === null ||
    executionTarget === null ||
    state === null ||
    typeof value.active !== 'boolean' ||
    claimedAt === null ||
    expiresAt === null ||
    version === null
  ) {
    return null
  }
  const startedAt = optionalTimestamp(value.startedAt)
  const lastReportAt = optionalTimestamp(value.lastReportAt)
  const releasedAt = optionalTimestamp(value.releasedAt)
  const reason = optionalBoundedText(value.reason, 2000)
  if (
    startedAt === undefined ||
    lastReportAt === undefined ||
    releasedAt === undefined ||
    reason === undefined
  ) {
    return null
  }
  return {
    claimId,
    objectiveId,
    revision,
    graphVersion,
    consumerId,
    executionRef,
    branch: localMiotsuWorkBranch(branch),
    executionTarget,
    state,
    active: value.active,
    ...(reason === null ? {} : { reason }),
    claimedAt,
    ...(startedAt === null ? {} : { startedAt }),
    ...(lastReportAt === null ? {} : { lastReportAt }),
    expiresAt,
    ...(releasedAt === null ? {} : { releasedAt }),
    version
  }
}
