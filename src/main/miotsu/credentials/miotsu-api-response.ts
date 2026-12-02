import type { MiotsuAuthenticationPin } from '../../../shared/miotsu/miotsu-connection-types'
import type { MiotsuCredentialError } from '../../../shared/miotsu/miotsu-credential-types'
import { readFetchResponseBytesWithinLimit } from '../../../shared/network/fetch-response-body'

/** Protocol error codes that are safe to surface; anything else is dropped. */
const KNOWN_ERROR_CODES = new Set([
  'unauthenticated',
  'forbidden',
  'insufficient_scope',
  'not_found',
  'conflict',
  'idempotency_key_reuse',
  'idempotency_in_progress',
  'precondition_failed',
  'precondition_required',
  'payload_too_large',
  'invalid_request',
  'unprocessable',
  'rate_limited',
  'internal',
  'upstream_error',
  'unavailable',
  'timeout'
])

export function authenticationHeader(
  pin: MiotsuAuthenticationPin,
  token: string
): Record<string, string> {
  return pin.header === 'Authorization'
    ? { Authorization: `Bearer ${token}` }
    : { 'x-api-key': token }
}

export function mapStatusFailure(
  status: number,
  body: string | null,
  token?: string,
  retryAfter?: string | null
): MiotsuCredentialError {
  if (status === 400) {
    const code = errorCode(body, token)
    return {
      code: 'invalid_request',
      message: 'Miotsu rejected this request as invalid.',
      status,
      ...(code === null ? {} : { detail: code })
    }
  }
  if (status === 401) {
    return {
      code: 'reauth_required',
      message: 'The Miotsu token is invalid, expired or revoked. Connect again with a new token.',
      status
    }
  }
  if (status === 403) {
    const code = errorCode(body, token)
    const rejectionCode = errorRejectionCode(body, token)
    if (code === 'insufficient_scope') {
      return {
        code: 'insufficient_scope',
        message: 'The Miotsu token lacks the scope this action needs.',
        status,
        detail: code,
        ...(rejectionCode === null ? {} : { rejectionCode })
      }
    }
    return {
      code: 'forbidden',
      message: 'Miotsu refused this action for the token owner. Check the account permission.',
      status,
      ...(code === null ? {} : { detail: code }),
      ...(rejectionCode === null ? {} : { rejectionCode })
    }
  }
  if (status === 404) {
    return {
      code: 'not_visible',
      message: 'Miotsu did not find that resource, or the token cannot see it.',
      status
    }
  }
  if (status === 409) {
    const code = errorCode(body, token)
    const rejectionCode = errorRejectionCode(body, token)
    return {
      code: 'conflict',
      message: 'Miotsu reported a conflict for this action.',
      status,
      ...(code === null ? {} : { detail: code }),
      ...(rejectionCode === null ? {} : { rejectionCode })
    }
  }
  if (status === 412) {
    const rejectionCode = errorRejectionCode(body, token)
    return {
      code: 'precondition_failed',
      message: 'The Miotsu resource changed before this action; re-read it and try again.',
      status,
      ...(rejectionCode === null ? {} : { rejectionCode })
    }
  }
  if (status === 422) {
    const rejectionCode = errorRejectionCode(body, token)
    return {
      code: 'unprocessable',
      message: 'Miotsu rejected the request as semantically invalid.',
      status,
      ...(rejectionCode === null ? {} : { rejectionCode })
    }
  }
  if (status === 428) {
    return {
      code: 'precondition_required',
      message: 'Miotsu requires a precondition for this action; re-read the resource first.',
      status
    }
  }
  if (status === 429) {
    const retryAfterSeconds = parseRetryAfterSeconds(retryAfter)
    return {
      code: 'rate_limited',
      message: 'Miotsu rate-limited this request. Try again shortly.',
      status,
      retryable: true,
      ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds })
    }
  }
  if (status >= 500) {
    return {
      code: 'server_error',
      message: 'The Miotsu instance is temporarily unavailable.',
      status,
      retryable: true
    }
  }
  return {
    code: 'invalid_response',
    message: `Miotsu returned an unexpected HTTP status ${status}.`,
    status
  }
}

export async function readBody(response: Response, maxBytes: number): Promise<string | null> {
  try {
    const bytes = await readFetchResponseBytesWithinLimit(response, maxBytes)
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

export async function cancelBody(response: Response): Promise<void> {
  await response.body?.cancel().catch(() => undefined)
}

export function mapTransportFailure(error: unknown): MiotsuCredentialError {
  if (isTlsFailure(error)) {
    return {
      code: 'transport',
      message: 'The Miotsu TLS certificate is not trusted by this host.',
      detail: 'tls_untrusted'
    }
  }
  return {
    code: 'transport',
    message: 'Kairo could not reach the Miotsu API.',
    retryable: true
  }
}

/** `Retry-After` is either delta-seconds or an HTTP date; the typed error carries seconds. */
function parseRetryAfterSeconds(value: string | null | undefined): number | undefined {
  const trimmed = value?.trim() ?? ''
  if (trimmed === '') {
    return undefined
  }
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed)
    return Number.isSafeInteger(seconds) ? seconds : undefined
  }
  const date = Date.parse(trimmed)
  if (Number.isNaN(date)) {
    return undefined
  }
  return Math.max(0, Math.ceil((date - Date.now()) / 1000))
}

function errorCode(body: string | null, token?: string): string | null {
  return errorField(body, 'code', token)
}

function errorRejectionCode(body: string | null, token?: string): string | null {
  if (body === null) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(body)
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'error' in parsed &&
      typeof parsed.error === 'object' &&
      parsed.error !== null &&
      'details' in parsed.error &&
      typeof parsed.error.details === 'object' &&
      parsed.error.details !== null &&
      'rejectionCode' in parsed.error.details &&
      typeof parsed.error.details.rejectionCode === 'string'
    ) {
      const code = parsed.error.details.rejectionCode
      if (
        !KNOWN_REJECTION_CODES.has(code) ||
        code.length > 64 ||
        (token !== undefined && code.includes(token))
      ) {
        return null
      }
      return code
    }
  } catch {}
  return null
}

const KNOWN_REJECTION_CODES = new Set([
  'missing_scope',
  'unauthorized',
  'scope_conflict',
  'revision_consumed',
  'inactive_claim',
  'terminal_objective',
  'evidence_required',
  'issue_kind_mismatch',
  'issue_not_required',
  'unsupported_capability',
  'invalid_objective',
  'stale_revision'
])

function errorField(body: string | null, field: string, token?: string): string | null {
  if (body === null) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(body)
    if (!isRecord(parsed) || !isRecord(parsed.error)) {
      return null
    }
    const code = parsed.error[field]
    if (
      typeof code !== 'string' ||
      !KNOWN_ERROR_CODES.has(code) ||
      code.length > 64 ||
      (token !== undefined && code.includes(token))
    ) {
      return null
    }
    return code
  } catch {}
  return null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isTlsFailure(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false
  }
  if ('cause' in error && isTlsFailure(error.cause)) {
    return true
  }
  const code = 'code' in error && typeof error.code === 'string' ? error.code : ''
  if (
    code.startsWith('ERR_TLS_') ||
    code.startsWith('ERR_SSL_') ||
    code === 'EPROTO' ||
    code.includes('CERT')
  ) {
    return true
  }
  const message = 'message' in error && typeof error.message === 'string' ? error.message : ''
  return /certificate|self[- ]signed|cert_|ssl/i.test(message)
}
