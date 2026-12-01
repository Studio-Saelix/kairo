import type { MiotsuCredentialError } from '../../../../shared/miotsu/miotsu-credential-types'
import { requestMiotsuApi } from '../../credentials/miotsu-api-client'
import { MIOTSU_READ_RESPONSE_LIMITS } from '../miotsu-response-guard'
import type { MiotsuReaderAccess } from '../miotsu-issue-reference'
import { requireMiotsuIdempotencyKey } from './miotsu-idempotency'

export type MiotsuWriteJsonResult =
  | { ok: true; status: number; json: unknown }
  | { ok: false; error: MiotsuCredentialError }

export type MiotsuWriteRequest = Readonly<{
  path: string
  method: 'POST' | 'DELETE'
  body?: unknown
  /** Set for a profile create that marks `Idempotency-Key` Required. */
  idempotencyKeyRequired?: boolean
  idempotencyKey?: string
  /** The current issue version, sent as a strong `If-Match` on a conditional mutation. */
  ifMatchVersion?: number
}>

const STRONG_VERSION = /^[1-9][0-9]*$/

/** Accepts `4` or `"4"` from a CLI flag and returns the positive version it names. */
export function parseMiotsuIfMatch(value: string): number | null {
  const trimmed = value.trim().replace(/^"|"$/g, '')
  if (!STRONG_VERSION.test(trimmed)) {
    return null
  }
  const version = Number(trimmed)
  return Number.isSafeInteger(version) && version > 0 ? version : null
}

export function formatMiotsuIfMatch(version: number): string {
  return `"${version}"`
}

/**
 * Sends one write through the S5B client. A required key that is missing, or a malformed
 * conditional version, is rejected here before any request leaves the process.
 */
export async function sendMiotsuWrite(
  access: MiotsuReaderAccess,
  request: MiotsuWriteRequest
): Promise<MiotsuWriteJsonResult> {
  const headers: Record<string, string> = {}
  if (request.idempotencyKeyRequired === true) {
    const key = requireMiotsuIdempotencyKey(request.idempotencyKey)
    if (typeof key !== 'string') {
      return { ok: false, error: key }
    }
    headers['Idempotency-Key'] = key
  } else if (request.idempotencyKey !== undefined) {
    const key = requireMiotsuIdempotencyKey(request.idempotencyKey)
    if (typeof key !== 'string') {
      return { ok: false, error: key }
    }
    headers['Idempotency-Key'] = key
  }
  if (request.ifMatchVersion !== undefined) {
    if (!Number.isSafeInteger(request.ifMatchVersion) || request.ifMatchVersion <= 0) {
      return { ok: false, error: invalidPrecondition() }
    }
    headers['If-Match'] = formatMiotsuIfMatch(request.ifMatchVersion)
  }

  const response = await requestMiotsuApi({
    connection: access.connection,
    token: access.token,
    path: request.path,
    method: request.method,
    ...(request.body === undefined ? {} : { body: request.body }),
    ...(Object.keys(headers).length === 0 ? {} : { headers }),
    limits: MIOTSU_READ_RESPONSE_LIMITS,
    ...(access.transport === undefined ? {} : { transport: access.transport })
  })
  return response.ok
    ? { ok: true, status: response.status, json: response.json }
    : { ok: false, error: response.error }
}

export function clientRequestError(message: string): MiotsuCredentialError {
  return { code: 'invalid_request', message }
}

function invalidPrecondition(): MiotsuCredentialError {
  return {
    code: 'precondition_required',
    message: 'A conditional Miotsu write needs a positive issue version as a strong If-Match.'
  }
}
