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
import { pageSize } from '../issues/miotsu-issue-reference'
import { redactMiotsuSecretText } from '../../../shared/miotsu/miotsu-secret-redaction'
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
const DEFAULT_LIST_PAGE_CAP = 1
const DEFAULT_LIST_ITEM_CAP = 500

export async function listMiotsuObjectivesApi(
  access: MiotsuReaderAccess,
  filters: MiotsuObjectiveListFilters
): Promise<MiotsuObjectivePageApiResult> {
  const maxPages = Math.min(filters.maxPages ?? DEFAULT_LIST_PAGE_CAP, 100)
  const maxItems = Math.min(filters.maxItems ?? DEFAULT_LIST_ITEM_CAP, 2000)
  const limit = pageSize(
    filters.limit,
    access.connection.manifest.limits.defaultPageSize,
    access.connection.manifest.limits.maxPageSize
  )
  if (limit === null) {
    return error(
      'invalid_request',
      '--limit must be a positive integer within the manifest maximum.'
    )
  }
  const seenCursors = new Set<string>()
  const seenIds = new Set<string>()
  const items: MiotsuObjectivePage['items'][number][] = []
  let cursor = filters.cursor
  let nextCursor: string | null = null
  for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
    const pageCursor = cursor
    if (cursor !== undefined) {
      if (seenCursors.has(cursor)) {
        break
      }
      seenCursors.add(cursor)
    }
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
    if (filters.delivery !== undefined) {
      query.set('delivery', filters.delivery)
    }
    if (filters.view !== undefined) {
      query.set('view', filters.view)
    }
    query.set('limit', String(limit))
    if (cursor !== undefined) {
      query.set('cursor', cursor)
    }
    const suffix = query.toString()
    const response = await sendMiotsuObjectiveRequest(access, {
      path: suffix.length === 0 ? OBJECTIVE_PATH : `${OBJECTIVE_PATH}?${suffix}`
    })
    if (!response.ok) {
      return response
    }
    const page = parseMiotsuObjectivePage(response.json)
    if (page === null) {
      return invalidResponse('list')
    }
    let truncated = false
    for (const objective of page.items) {
      if (seenIds.has(objective.objectiveId)) {
        continue
      }
      if (items.length >= maxItems && pageCursor !== undefined) {
        truncated = true
        break
      }
      seenIds.add(objective.objectiveId)
      items.push(objective)
    }
    // A page cut short must resume at that same page, never skip its remaining items.
    nextCursor = truncated ? (pageCursor ?? page.nextCursor) : page.nextCursor
    if (nextCursor === null || (!truncated && items.length >= maxItems)) {
      break
    }
    cursor = nextCursor
  }
  return { ok: true, page: { items, nextCursor } }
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
  // A conditional write needs the strong ETag the server just returned, not the body's version.
  if (response.etagVersion === null || response.etagVersion !== objective.version) {
    return error(
      'invalid_response',
      'Miotsu did not return a strong ETag matching the objective record.'
    )
  }
  return {
    ok: true,
    objective,
    etagVersion: response.etagVersion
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
      branch: redactMiotsuSecretText(input.branch),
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
  // A strong ETag is exactly a quoted opaque value; weak, bare and single-quoted forms are refused.
  const match = /^"([1-9][0-9]*)"$/.exec(value.trim())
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

function error(
  code: MiotsuCredentialError['code'],
  message: string
): { ok: false; error: MiotsuCredentialError } {
  return { ok: false, error: { code, message } }
}
