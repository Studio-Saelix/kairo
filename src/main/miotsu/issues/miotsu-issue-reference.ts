import type {
  MiotsuCredentialError,
  MiotsuStoredConnection
} from '../../../shared/miotsu/miotsu-credential-types'
import type { MiotsuIssueReference } from '../../../shared/miotsu/miotsu-issue-types'
import { requestMiotsuApi, type MiotsuApiTransport } from '../credentials/miotsu-api-client'
import { MIOTSU_READ_RESPONSE_LIMITS } from './miotsu-response-guard'
import { isMiotsuRouteSegment } from '../../../shared/miotsu/miotsu-identity'

const IDENTIFIER = /^([A-Z][A-Z0-9]{0,9})-([1-9][0-9]*)$/
const RFC_3339_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/

export type MiotsuReaderAccess = Readonly<{
  connection: MiotsuStoredConnection
  token: string
  transport?: MiotsuApiTransport
}>

export type MiotsuJsonResult =
  | { ok: true; json: unknown }
  | { ok: false; error: MiotsuCredentialError }

export class MiotsuRequestCounter {
  private used = 0

  count(): void {
    this.used += 1
  }

  get requests(): number {
    return this.used
  }
}

/** Parses the durable-id and human-identifier forms; a consumer stores only the returned id. REQ-102. */
export function parseMiotsuIssueReference(value: string): MiotsuIssueReference | null {
  const trimmed = value.trim()
  const identifier = IDENTIFIER.exec(trimmed)
  if (identifier !== null) {
    return {
      kind: 'identifier',
      projectKey: identifier[1],
      sequenceNumber: identifier[2],
      identifier: trimmed
    }
  }
  if (isMiotsuRouteSegment(trimmed)) {
    return { kind: 'id', id: trimmed }
  }
  return null
}

export function miotsuConnectionAdvertises(
  connection: MiotsuStoredConnection,
  capability: string
): boolean {
  return connection.manifest.capabilities.some((entry) => entry.name === capability)
}

export async function requestMiotsuJson(
  access: MiotsuReaderAccess,
  path: string,
  counter?: MiotsuRequestCounter
): Promise<MiotsuJsonResult> {
  counter?.count()
  const response = await requestMiotsuApi({
    connection: access.connection,
    token: access.token,
    path,
    limits: MIOTSU_READ_RESPONSE_LIMITS,
    ...(access.transport === undefined ? {} : { transport: access.transport })
  })
  return response.ok ? { ok: true, json: response.json } : { ok: false, error: response.error }
}

export function pageSize(
  limit: number | undefined,
  defaultPageSize: number,
  maxPageSize: number
): number | null {
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit <= 0)) {
    return null
  }
  const requested = limit ?? Math.min(defaultPageSize, maxPageSize)
  return Math.max(1, Math.min(requested, maxPageSize))
}

export function positiveCap(value: number | undefined, fallback: number): number | null {
  if (value === undefined) {
    return fallback
  }
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

export function validCursor(cursor: string, access: MiotsuReaderAccess): boolean {
  return (
    cursor.length > 0 &&
    cursor.length <= access.connection.manifest.limits.cursorMaxLength &&
    !cursor.includes('#')
  )
}

export function isRfc3339DateTime(value: string): boolean {
  return RFC_3339_DATE_TIME.test(value) && !Number.isNaN(new Date(value).getTime())
}

export function itemId(value: unknown): string {
  if (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    typeof value.id === 'string'
  ) {
    return value.id
  }
  return ''
}

export function repeatedCursor(): { ok: false; error: MiotsuCredentialError } {
  return {
    ok: false,
    error: {
      code: 'invalid_response',
      message:
        'The Miotsu API repeated a pagination cursor, so Kairo stopped the scan instead of looping.',
      detail: 'repeated_cursor'
    }
  }
}

export function missingCapability(capability: string): { ok: false; error: MiotsuCredentialError } {
  return {
    ok: false,
    error: {
      code: 'invalid_request',
      message: `This Miotsu connection does not advertise the ${capability} capability.`,
      detail: 'capability_not_advertised'
    }
  }
}

export function invalidRequest(message: string): { ok: false; error: MiotsuCredentialError } {
  return { ok: false, error: { code: 'invalid_request', message } }
}

export function invalidResponse(message: string): { ok: false; error: MiotsuCredentialError } {
  return { ok: false, error: { code: 'invalid_response', message } }
}
