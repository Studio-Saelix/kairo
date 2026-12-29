import type {
  MiotsuObjectiveClaim,
  MiotsuObjectivePage,
  MiotsuObjectiveRecord,
  MiotsuObjectiveStatus
} from '../../../shared/miotsu/miotsu-objective-types'
import { MIOTSU_OBJECTIVE_STATUSES } from '../../../shared/miotsu/miotsu-objective-types'
import {
  readAcceptanceCriteria,
  readApprovedPrerequisites,
  readConstraints,
  readMerge,
  readPolicy,
  readRepositories,
  readRequestedTarget,
  readRequiredWork,
  readVerification
} from './miotsu-objective-field-readers'
import { readObjectiveDocument } from './miotsu-objective-document-reader'
import { parseMiotsuObjectiveClaim } from './miotsu-objective-claim-model'
import {
  boundedText,
  optionalBoundedText,
  identifier,
  isRecord,
  positiveInteger,
  timestamp
} from './miotsu-objective-model-values'

export function parseMiotsuObjectivePage(value: unknown): MiotsuObjectivePage | null {
  if (!isRecord(value) || !Array.isArray(value.items)) {
    return null
  }
  const items: MiotsuObjectiveRecord[] = []
  for (const item of value.items) {
    const objective = parseMiotsuObjective(item)
    if (objective === null) {
      return null
    }
    items.push(objective)
  }
  const cursor = value.nextCursor
  if (
    cursor !== null &&
    cursor !== undefined &&
    (typeof cursor !== 'string' || cursor.length === 0 || cursor.length > 2048)
  ) {
    return null
  }
  return { items, nextCursor: typeof cursor === 'string' ? cursor : null }
}

export function parseMiotsuObjective(value: unknown): MiotsuObjectiveRecord | null {
  if (!isRecord(value)) {
    return null
  }
  const objectiveId = identifier(value.objectiveId)
  const revision = positiveInteger(value.revision)
  const principalId = boundedText(value.principalId, 200)
  const desiredOutcome = boundedText(value.desiredOutcome, 4000)
  const status = statusOf(value.status)
  const version = positiveInteger(value.version)
  const createdAt = timestamp(value.createdAt)
  const updatedAt = timestamp(value.updatedAt)
  if (
    objectiveId === null ||
    revision === null ||
    principalId === null ||
    desiredOutcome === null ||
    status === null ||
    version === null ||
    createdAt === null ||
    updatedAt === null
  ) {
    return null
  }
  const executionTarget = readRequestedTarget(value.executionTarget)
  const document = readObjectiveDocument(value.document)
  if (executionTarget === null || document === null) {
    return null
  }
  const target = optionalTarget(value.target)
  const deliveryId = optionalDeliveryId(value.deliveryId)
  const deliveryName = optionalBoundedText(value.deliveryName, 100)
  if (target === undefined || deliveryId === undefined || deliveryName === undefined) {
    return null
  }
  const requiredWork = readRequiredWork(value.requiredWork)
  const acceptanceCriteria = readAcceptanceCriteria(value.acceptanceCriteria)
  const approvedPrerequisites = readApprovedPrerequisites(value.approvedPrerequisites)
  const repositories = readRepositories(value.repositories)
  const policy = readPolicy(value.policy)
  const verification = readVerification(value.verification)
  const merge = readMerge(value.merge)
  const constraints = readConstraints(value.constraints)
  const claims = readClaims(value.claims, objectiveId)
  if (
    requiredWork === null ||
    acceptanceCriteria === null ||
    approvedPrerequisites === null ||
    repositories === null ||
    policy === null ||
    verification === null ||
    merge === null ||
    constraints === null ||
    claims === null
  ) {
    return null
  }
  return {
    objectiveId,
    revision,
    principalId,
    desiredOutcome,
    status,
    executionTarget: { requested: executionTarget },
    ...(target === null ? {} : { target }),
    ...(deliveryId === null ? {} : { deliveryId }),
    ...(deliveryName === null ? {} : { deliveryName }),
    document,
    requiredWork,
    acceptanceCriteria,
    approvedPrerequisites,
    repositories,
    policy,
    verification,
    merge,
    constraints,
    claims,
    createdAt,
    updatedAt,
    version
  }
}

export function parseMiotsuObjectiveClaimResponse(
  value: unknown
): { objective: MiotsuObjectiveRecord; claim: MiotsuObjectiveClaim } | null {
  if (!isRecord(value)) {
    return null
  }
  const objective = parseMiotsuObjective(value.objective)
  const claim = parseMiotsuObjectiveClaim(value.claim)
  return objective === null || claim === null ? null : { objective, claim }
}

function readClaims(value: unknown, objectiveId: string): readonly MiotsuObjectiveClaim[] | null {
  if (!Array.isArray(value)) {
    return null
  }
  const claims: MiotsuObjectiveClaim[] = []
  for (const item of value) {
    const claim = parseMiotsuObjectiveClaim(item)
    if (claim === null || claim.objectiveId !== objectiveId) {
      return null
    }
    claims.push(claim)
  }
  const live = claims.filter((claim) => claim.state === 'claimed' || claim.state === 'started')
  if (live.length > 1) {
    return null
  }
  return claims
}

function statusOf(value: unknown): MiotsuObjectiveStatus | null {
  return typeof value === 'string'
    ? (MIOTSU_OBJECTIVE_STATUSES.find((status) => status === value) ?? null)
    : null
}

const TARGET_PATTERN = /^(?:worktree|bot:[A-Za-z0-9_.@-]{1,200})$/u
const DELIVERY_ID_PATTERN = /^(?!\.\.?$)[A-Za-z0-9._~-]{1,200}$/u

function optionalTarget(value: unknown): string | null | undefined {
  if (value === undefined) {
    return null
  }
  return typeof value === 'string' && TARGET_PATTERN.test(value) ? value : undefined
}

function optionalDeliveryId(value: unknown): string | null | undefined {
  if (value === undefined) {
    return null
  }
  return typeof value === 'string' && DELIVERY_ID_PATTERN.test(value) ? value : undefined
}
