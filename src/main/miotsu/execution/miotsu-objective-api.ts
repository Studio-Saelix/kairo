import type { MiotsuCredentialError } from '../../../shared/miotsu/miotsu-credential-types'
import type {
  MiotsuObjectiveEvidenceReceipt,
  MiotsuObjectiveListFilters,
  MiotsuObjectivePage,
  MiotsuObjectiveRecord
} from '../../../shared/miotsu/miotsu-objective-types'
import { requestMiotsuApi, type MiotsuApiResponse } from '../credentials/miotsu-api-client'
import type { MiotsuReaderAccess } from '../issues/miotsu-issue-reference'
import { MIOTSU_READ_RESPONSE_LIMITS } from '../issues/miotsu-response-guard'
import { formatMiotsuIfMatch } from '../issues/writes/miotsu-write-request'
import { requireMiotsuIdempotencyKey } from '../issues/writes/miotsu-idempotency'
import {
  parseMiotsuObjective,
  parseMiotsuObjectiveClaimResponse,
  parseMiotsuObjectivePage
} from './miotsu-objective-model'

export type MiotsuObjectiveRequestResult =
  | {
      ok: true
      status: number
      json: unknown
      etagVersion: number | null
      replayed: boolean
    }
  | { ok: false; error: MiotsuCredentialError }

export type MiotsuObjectiveReadApiResult =
  | { ok: true; objective: MiotsuObjectiveRecord; etagVersion: number }
  | { ok: false; error: MiotsuCredentialError }

export type MiotsuObjectivePageApiResult =
  | { ok: true; page: MiotsuObjectivePage }
  | { ok: false; error: MiotsuCredentialError }

export type MiotsuObjectiveClaimApiResult =
  | {
      ok: true
      objective: MiotsuObjectiveRecord
      claimId: string
      etagVersion: number | null
      replayed: boolean
    }
  | { ok: false; error: MiotsuCredentialError }

export type MiotsuObjectiveWriteApiResult =
  | { ok: true; objective: MiotsuObjectiveRecord; etagVersion: number | null; replayed: boolean }
  | { ok: false; error: MiotsuCredentialError }

export type MiotsuObjectiveEvidenceApiResult =
  | {
      ok: true
      receipt: MiotsuObjectiveEvidenceReceipt
      etagVersion: number | null
      replayed: boolean
    }
  | { ok: false; error: MiotsuCredentialError }

const OBJECTIVE_PATH = '/objectives'

export async function listMiotsuObjectivesApi(
  access: MiotsuReaderAccess,
  filters: MiotsuObjectiveListFilters
): Promise<MiotsuObjectivePageApiResult> {
  const query = new URLSearchParams()
  if (filters.status !== undefined) {
    query.set('status', filters.status)
  }
  if (filters.updatedSince !== undefined) {
    query.set('updatedSince', filters.updatedSince)
  }
  if (filters.includeClosed === true) {
    query.set('includeClosed', 'true')
  }
  if (filters.limit !== undefined) {
    query.set('limit', String(filters.limit))
  }
  if (filters.cursor !== undefined) {
    query.set('cursor', filters.cursor)
  }
  const suffix = query.toString()
  const response = await sendMiotsuObjectiveRequest(access, {
    path: suffix.length === 0 ? OBJECTIVE_PATH : `${OBJECTIVE_PATH}?${suffix}`
  })
  if (!response.ok) {
    return response
  }
  const page = parseMiotsuObjectivePage(response.json)
  return page === null ? invalidResponse('list') : { ok: true, page }
}

export async function readMiotsuObjectiveApi(
  access: MiotsuReaderAccess,
  objectiveId: string
): Promise<MiotsuObjectiveReadApiResult> {
  const response = await sendMiotsuObjectiveRequest(access, { path: objectivePath(objectiveId) })
  if (!response.ok) {
    return response
  }
  const objective = parseMiotsuObjective(response.json)
  if (objective === null) {
    return invalidResponse('read')
  }
  return {
    ok: true,
    objective,
    etagVersion: response.etagVersion ?? objective.version
  }
}

export async function claimMiotsuObjectiveApi(
  access: MiotsuReaderAccess,
  input: Readonly<{
    objectiveId: string
    ifMatchVersion: number
    idempotencyKey: string
    executionRef: string
    branch: string
    executionTarget: 'interactive' | 'ci'
  }>
): Promise<MiotsuObjectiveClaimApiResult> {
  const key = requireMiotsuIdempotencyKey(input.idempotencyKey)
  if (typeof key !== 'string') {
    return { ok: false, error: key }
  }
  const response = await sendMiotsuObjectiveRequest(access, {
    path: `${objectivePath(input.objectiveId)}/claims`,
    method: 'POST',
    headers: { 'Idempotency-Key': key, 'If-Match': formatMiotsuIfMatch(input.ifMatchVersion) },
    body: {
      executionRef: input.executionRef,
      branch: input.branch,
      executionTarget: input.executionTarget
    }
  })
  if (!response.ok) {
    return response
  }
  const parsed = parseMiotsuObjectiveClaimResponse(response.json)
  if (parsed === null) {
    return invalidResponse('claim')
  }
  return {
    ok: true,
    objective: parsed.objective,
    claimId: parsed.claim.claimId,
    etagVersion: response.etagVersion,
    replayed: response.replayed
  }
}

type SendInput = Readonly<{
  path: string
  method?: 'GET' | 'POST'
  headers?: Readonly<Record<string, string>>
  body?: unknown
}>

export async function sendMiotsuObjectiveRequest(
  access: MiotsuReaderAccess,
  input: SendInput
): Promise<MiotsuObjectiveRequestResult> {
  const response = await requestMiotsuApi({
    connection: access.connection,
    token: access.token,
    path: input.path,
    ...(input.method === undefined ? {} : { method: input.method }),
    ...(input.headers === undefined ? {} : { headers: input.headers }),
    ...(input.body === undefined ? {} : { body: input.body }),
    limits: MIOTSU_READ_RESPONSE_LIMITS,
    ...(access.transport === undefined ? {} : { transport: access.transport })
  })
  return mapApiResponse(response)
}

function mapApiResponse(response: MiotsuApiResponse): MiotsuObjectiveRequestResult {
  if (!response.ok) {
    return response
  }
  return {
    ok: true,
    status: response.status,
    json: response.json,
    etagVersion: parseEtagVersion(response.headers.etag),
    replayed: response.headers['idempotent-replayed'] === 'true'
  }
}

export function parseEtagVersion(value: string | undefined): number | null {
  if (value === undefined) {
    return null
  }
  const match = /^"?([1-9][0-9]*)"?$/.exec(value.trim())
  if (match === null) {
    return null
  }
  const version = Number(match[1])
  return Number.isSafeInteger(version) ? version : null
}

export function objectivePath(objectiveId: string): string {
  return `${OBJECTIVE_PATH}/${encodeURIComponent(objectiveId)}`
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
