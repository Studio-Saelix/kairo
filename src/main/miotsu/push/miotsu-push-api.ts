import type { MiotsuCredentialError } from '../../../shared/miotsu/miotsu-credential-types'
import type {
  MiotsuPushRegistration,
  MiotsuPushRegistrationResult,
  MiotsuPushResetListPage,
  MiotsuPushResetListResult,
  MiotsuPushResetReadResult
} from '../../../shared/miotsu/miotsu-push-types'
import { resolveMiotsuApiRequestUrl } from '../../../shared/miotsu/miotsu-api-request'
import { requestMiotsuApi, type MiotsuApiTransport } from '../credentials/miotsu-api-client'
import {
  authenticationHeader,
  mapStatusFailure,
  readBody
} from '../credentials/miotsu-api-response'
import type { MiotsuReaderAccess } from '../issues/miotsu-issue-reference'
import { listMiotsuObjectivesApi, readMiotsuObjectiveApi } from '../execution/miotsu-objective-api'
import { errorReason, parseRegistrationRecord } from './miotsu-push-parse'

const ERROR_BODY_MAX_BYTES = 64 * 1024
export const MIOTSU_PUSH_MAX_STREAM_OPEN_TIMEOUT_MS = 30_000

export type MiotsuPushStreamTransport = {
  request(url: string, init: RequestInit, addresses: readonly string[]): Promise<Response>
}

export type MiotsuPushOpenResult =
  | { ok: true; response: Response }
  | {
      ok: false
      error: MiotsuCredentialError
      /** A 400 invalid_cursor: reconnect once without a cursor, then stop. */
      retryWithoutCursor: boolean
      /** A 401, 403 or 404 at open: final until the token, delivery or ownership changes. */
      final: boolean
    }

export async function registerMiotsuConsumer(
  access: MiotsuReaderAccess,
  registration: MiotsuPushRegistration,
  transport?: MiotsuApiTransport
): Promise<MiotsuPushRegistrationResult> {
  const response = await requestMiotsuApi({
    connection: access.connection,
    token: access.token,
    path: '/objectives/consumers',
    method: 'POST',
    body: {
      deliveryId: registration.deliveryId,
      displayName: registration.displayName,
      bots: registration.bots,
      features: registration.features,
      ...(registration.cursor === undefined ? {} : { cursor: registration.cursor })
    },
    ...(transport === undefined ? {} : { transport })
  })
  if (!response.ok) {
    return response
  }
  const record = parseRegistrationRecord(response.json)
  return record === null
    ? {
        ok: false,
        error: {
          code: 'invalid_response',
          message: 'Miotsu did not return a valid delivery registration.'
        }
      }
    : { ok: true, record }
}

export async function openMiotsuEventStream(
  access: MiotsuReaderAccess,
  input: Readonly<{ deliveryId: string; cursor: string | null; signal?: AbortSignal }>,
  transport: MiotsuPushStreamTransport
): Promise<MiotsuPushOpenResult> {
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    return {
      ok: false,
      error: {
        code: 'transport',
        message: 'Kairo refuses to send a Miotsu token while certificate validation is disabled.',
        detail: 'tls_untrusted'
      },
      retryWithoutCursor: false,
      final: true
    }
  }
  const query = new URLSearchParams({ delivery: input.deliveryId })
  if (input.cursor !== null) {
    query.set('cursor', input.cursor)
  }
  const resolved = resolveMiotsuApiRequestUrl(
    access.connection.apiBaseUrl,
    `/objectives/events?${query.toString()}`,
    access.connection.pinnedAddresses
  )
  if (!resolved.ok) {
    return {
      ok: false,
      error: {
        code: 'invalid_request',
        message: `Kairo cannot build the Miotsu event stream request: ${resolved.reason}`
      },
      retryWithoutCursor: false,
      final: true
    }
  }
  let response: Response
  try {
    response = await transport.request(
      resolved.url,
      {
        method: 'GET',
        headers: {
          Accept: 'text/event-stream',
          'Cache-Control': 'no-cache',
          ...(input.cursor === null ? {} : { 'Last-Event-ID': input.cursor }),
          ...authenticationHeader(access.connection.authentication, access.token)
        },
        redirect: 'manual',
        signal: input.signal ?? AbortSignal.timeout(MIOTSU_PUSH_MAX_STREAM_OPEN_TIMEOUT_MS)
      },
      resolved.addresses
    )
  } catch (error) {
    return {
      ok: false,
      error: transportFailure(error),
      retryWithoutCursor: false,
      final: false
    }
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => undefined)
    return {
      ok: false,
      error: {
        code: 'redirect_rejected',
        message:
          'The Miotsu event stream redirected a credential-bearing request. Kairo will not follow it.',
        status: response.status
      },
      retryWithoutCursor: false,
      final: true
    }
  }
  if (response.status < 200 || response.status >= 300) {
    const body = await readBody(response, ERROR_BODY_MAX_BYTES)
    const reason = errorReason(body)
    const error = mapStatusFailure(
      response.status,
      body,
      access.token,
      response.headers.get('retry-after')
    )
    const atOpenFinal =
      response.status === 401 || response.status === 403 || response.status === 404
    return {
      ok: false,
      error: reason === null || reason === error.detail ? error : { ...error, detail: reason },
      retryWithoutCursor: response.status === 400 && reason === 'invalid_cursor',
      final: atOpenFinal
    }
  }
  const contentType = response.headers.get('content-type') ?? ''
  if (!contentType.toLowerCase().startsWith('text/event-stream')) {
    await response.body?.cancel().catch(() => undefined)
    return {
      ok: false,
      error: {
        code: 'invalid_response',
        message: 'Miotsu did not open an event stream for the push delivery.',
        status: response.status
      },
      retryWithoutCursor: false,
      final: false
    }
  }
  return { ok: true, response }
}

export async function listMiotsuResetObjectives(
  access: MiotsuReaderAccess,
  input: Readonly<{ deliveryId: string; updatedSince: string }>
): Promise<MiotsuPushResetListResult> {
  const objectives: MiotsuPushResetListPage['objectives'][number][] = []
  const seenCursors = new Set<string>()
  let cursor: string | undefined
  for (let page = 0; page < 100; page += 1) {
    const result = await listMiotsuObjectivesApi(access, {
      delivery: input.deliveryId,
      view: 'reset',
      updatedSince: input.updatedSince,
      maxPages: 1,
      maxItems: 2_000,
      ...(cursor === undefined ? {} : { cursor })
    })
    if (!result.ok) {
      return result
    }
    objectives.push(
      ...result.page.items.map((objective) => ({
        objectiveId: objective.objectiveId,
        revision: objective.revision,
        status: objective.status,
        graphVersion: objective.document.graphVersion,
        repository: objective.repositories[0] ?? null,
        target: objective.target ?? null,
        ...(objective.deliveryId === undefined ? {} : { deliveryId: objective.deliveryId }),
        ...(objective.deliveryName === undefined ? {} : { deliveryName: objective.deliveryName })
      }))
    )
    const next = result.page.nextCursor
    if (next === null || seenCursors.has(next)) {
      return { ok: true, page: { objectives, nextCursor: next } }
    }
    seenCursors.add(next)
    cursor = next
  }
  return { ok: true, page: { objectives, nextCursor: cursor ?? null } }
}

export async function readMiotsuResetObjective(
  access: MiotsuReaderAccess,
  objectiveId: string
): Promise<MiotsuPushResetReadResult> {
  const result = await readMiotsuObjectiveApi(access, objectiveId)
  if (!result.ok) {
    return result
  }
  return {
    ok: true,
    objective: {
      objectiveId: result.objective.objectiveId,
      revision: result.objective.revision,
      status: result.objective.status,
      graphVersion: result.objective.document.graphVersion,
      repository: result.objective.repositories[0] ?? null,
      target: result.objective.target ?? null,
      ...(result.objective.deliveryId === undefined
        ? {}
        : { deliveryId: result.objective.deliveryId }),
      ...(result.objective.deliveryName === undefined
        ? {}
        : { deliveryName: result.objective.deliveryName })
    }
  }
}

function transportFailure(error: unknown): MiotsuCredentialError {
  const aborted =
    typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError'
  return {
    code: 'transport',
    message: aborted
      ? 'The Miotsu event stream timed out before it opened.'
      : 'Kairo could not open the Miotsu event stream.',
    retryable: true
  }
}
