import type { MiotsuCredentialError } from '../../../shared/miotsu/miotsu-credential-types'
import type { MiotsuObjectiveEvidenceReceipt } from '../../../shared/miotsu/miotsu-objective-types'
import { formatMiotsuIfMatch } from '../issues/writes/miotsu-write-request'
import { requireMiotsuIdempotencyKey } from '../issues/writes/miotsu-idempotency'
import type { MiotsuReaderAccess } from '../issues/miotsu-issue-reference'
import { parseMiotsuObjective } from './miotsu-objective-model'
import {
  sendMiotsuObjectiveRequest,
  objectivePath,
  type MiotsuObjectiveEvidenceApiResult,
  type MiotsuObjectiveWriteApiResult
} from './miotsu-objective-api'

export async function startMiotsuObjectiveApi(
  access: MiotsuReaderAccess,
  input: Readonly<{
    objectiveId: string
    claimId: string
    ifMatchVersion: number
    revision: number
    graphVersion: string
    executionRef: string
  }>
): Promise<MiotsuObjectiveWriteApiResult> {
  return writeObjective(access, input, 'start', {})
}

export async function reportMiotsuObjectiveStatusApi(
  access: MiotsuReaderAccess,
  input: Readonly<{
    objectiveId: string
    claimId: string
    ifMatchVersion: number
    idempotencyKey: string
    revision: number
    graphVersion: string
    executionRef: string
    state: 'executing' | 'blocked' | 'waiting' | 'failed'
    message?: string
  }>
): Promise<MiotsuObjectiveWriteApiResult> {
  return writeObjective(access, input, 'status', {
    idempotencyKey: input.idempotencyKey,
    body: {
      state: input.state,
      ...(input.message === undefined ? {} : { message: input.message })
    }
  })
}

export async function completeMiotsuObjectiveApi(
  access: MiotsuReaderAccess,
  input: Readonly<{
    objectiveId: string
    claimId: string
    ifMatchVersion: number
    idempotencyKey: string
    revision: number
    graphVersion: string
    executionRef: string
    receiptIds: readonly string[]
  }>
): Promise<MiotsuObjectiveWriteApiResult> {
  return writeObjective(access, input, 'complete', {
    idempotencyKey: input.idempotencyKey,
    body: { receiptIds: [...input.receiptIds] }
  })
}

export async function cancelMiotsuObjectiveClaimApi(
  access: MiotsuReaderAccess,
  input: Readonly<{
    objectiveId: string
    claimId: string
    ifMatchVersion: number
    revision: number
    graphVersion: string
    executionRef: string
    reason: string
  }>
): Promise<MiotsuObjectiveWriteApiResult> {
  return writeObjective(access, input, 'cancel', { body: { reason: input.reason } })
}

export async function releaseMiotsuObjectiveClaimApi(
  access: MiotsuReaderAccess,
  input: Readonly<{
    objectiveId: string
    claimId: string
    ifMatchVersion: number
    revision: number
    graphVersion: string
    executionRef: string
    reason: string
  }>
): Promise<MiotsuObjectiveWriteApiResult> {
  return writeObjective(access, input, 'release', { body: { reason: input.reason } })
}

export async function failMiotsuObjectiveClaimApi(
  access: MiotsuReaderAccess,
  input: Readonly<{
    objectiveId: string
    claimId: string
    ifMatchVersion: number
    revision: number
    graphVersion: string
    executionRef: string
    reason: string
  }>
): Promise<MiotsuObjectiveWriteApiResult> {
  return writeObjective(access, input, 'fail', { body: { reason: input.reason } })
}

export async function reportMiotsuObjectiveEvidenceApi(
  access: MiotsuReaderAccess,
  input: Readonly<{
    objectiveId: string
    claimId: string
    ifMatchVersion: number
    receipt: MiotsuObjectiveEvidenceReceipt
  }>
): Promise<MiotsuObjectiveEvidenceApiResult> {
  const key = requireMiotsuIdempotencyKey(input.receipt.receiptId)
  if (typeof key !== 'string') {
    return { ok: false, error: key }
  }
  const response = await sendMiotsuObjectiveRequest(access, {
    path: `${objectivePath(input.objectiveId)}/claims/${encodeURIComponent(input.claimId)}/evidence`,
    method: 'POST',
    headers: { 'Idempotency-Key': key, 'If-Match': formatMiotsuIfMatch(input.ifMatchVersion) },
    body: input.receipt
  })
  if (!response.ok) {
    return response
  }
  const accepted = parseMiotsuEvidenceResponse(response.json, input.receipt)
  if (!accepted) {
    return invalidResponse('evidence')
  }
  return {
    ok: true,
    receipt: input.receipt,
    etagVersion: accepted.objectiveVersion ?? response.etagVersion,
    replayed: response.replayed
  }
}

function parseMiotsuEvidenceResponse(
  value: unknown,
  submitted: MiotsuObjectiveEvidenceReceipt
): { objectiveVersion: number | null } | null {
  if (!isRecord(value)) {
    return null
  }
  const receipt = value.receipt
  if (
    !isRecord(receipt) ||
    receipt.receiptId !== submitted.receiptId ||
    receipt.objectiveId !== submitted.objectiveId ||
    receipt.claimId !== submitted.claimId ||
    receipt.executionRef !== submitted.executionRef ||
    receipt.revision !== submitted.revision ||
    receipt.graphVersion !== submitted.graphVersion ||
    receipt.issueKind !== submitted.issueKind ||
    receipt.outcome !== submitted.outcome ||
    receipt.repository !== submitted.repository ||
    receipt.branch !== submitted.branch ||
    !isRecord(receipt.issueRef) ||
    receipt.issueRef.issueId !== submitted.issueRef.issueId
  ) {
    return null
  }
  const objectiveVersion = value.objectiveVersion
  if (
    objectiveVersion !== undefined &&
    (typeof objectiveVersion !== 'number' ||
      !Number.isSafeInteger(objectiveVersion) ||
      objectiveVersion < 1)
  ) {
    return null
  }
  return { objectiveVersion: typeof objectiveVersion === 'number' ? objectiveVersion : null }
}

async function writeObjective(
  access: MiotsuReaderAccess,
  input: Readonly<{
    objectiveId: string
    claimId: string
    ifMatchVersion: number
    revision: number
    graphVersion: string
    executionRef: string
  }>,
  operation: 'start' | 'status' | 'complete' | 'cancel' | 'release' | 'fail',
  extra: Readonly<{ idempotencyKey?: string; body?: Record<string, unknown> }>
): Promise<MiotsuObjectiveWriteApiResult> {
  const headers: Record<string, string> = {
    'If-Match': formatMiotsuIfMatch(input.ifMatchVersion)
  }
  if (extra.idempotencyKey !== undefined) {
    const key = requireMiotsuIdempotencyKey(extra.idempotencyKey)
    if (typeof key !== 'string') {
      return { ok: false, error: key }
    }
    headers['Idempotency-Key'] = key
  }
  const response = await sendMiotsuObjectiveRequest(access, {
    path: `${objectivePath(input.objectiveId)}/claims/${encodeURIComponent(input.claimId)}/${operation}`,
    method: 'POST',
    headers,
    body: {
      revision: input.revision,
      graphVersion: input.graphVersion,
      executionRef: input.executionRef,
      ...extra.body
    }
  })
  if (!response.ok) {
    return response
  }
  const objective = parseMiotsuObjective(response.json)
  if (objective === null) {
    return invalidResponse(operation)
  }
  return {
    ok: true,
    objective,
    etagVersion: response.etagVersion,
    replayed: response.replayed
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function invalidResponse(operation: string): { ok: false; error: MiotsuCredentialError } {
  return {
    ok: false,
    error: {
      code: 'invalid_response',
      message: `The Miotsu API did not return the objective record the ${operation} operation requires.`
    }
  }
}
