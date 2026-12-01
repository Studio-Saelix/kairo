import type {
  MiotsuCredentialError,
  MiotsuStoredConnection
} from '../../../shared/miotsu/miotsu-credential-types'
import { requestMiotsuApi, type MiotsuApiTransport } from './miotsu-api-client'
import { MIOTSU_TOKEN_PATH } from './miotsu-connection-input'

/** The authenticated token snapshot Miotsu returns; it is the only source of write scopes. */
export type MiotsuTokenSnapshot = Readonly<{
  scopes: readonly string[]
  projectIds: readonly string[]
  /** Absent means the instance did not report it, not that the token never expires. */
  expiresAt?: string | null
}>

export type MiotsuTokenIntrospectionResult =
  | { ok: true; snapshot: MiotsuTokenSnapshot }
  | { ok: false; error: MiotsuCredentialError }

/**
 * Reads `/tokens/current` so Kairo never infers a token's write scopes from the manifest or from
 * the read it just performed. A revoked token is reported as re-authentication, not as a
 * connection with unknown scopes.
 */
export async function introspectMiotsuToken(
  connection: Pick<MiotsuStoredConnection, 'apiBaseUrl' | 'pinnedAddresses' | 'authentication'>,
  token: string,
  transport?: MiotsuApiTransport
): Promise<MiotsuTokenIntrospectionResult> {
  const response = await requestMiotsuApi({
    connection,
    token,
    path: MIOTSU_TOKEN_PATH,
    ...(transport === undefined ? {} : { transport })
  })
  if (!response.ok) {
    return response
  }
  const snapshot = parseMiotsuTokenSnapshot(response.json)
  if (snapshot === null) {
    return {
      ok: false,
      error: {
        code: 'invalid_response',
        message: 'The Miotsu API did not return the token introspection Kairo requires.',
        status: response.status
      }
    }
  }
  if (snapshot.revokedAt !== null) {
    return {
      ok: false,
      error: {
        code: 'reauth_required',
        message: 'Miotsu reports that this token was revoked. Create a new token and connect again.'
      }
    }
  }
  return {
    ok: true,
    snapshot: {
      scopes: snapshot.scopes,
      projectIds: snapshot.projectIds,
      ...(snapshot.expiresAt === undefined ? {} : { expiresAt: snapshot.expiresAt })
    }
  }
}

type ParsedTokenSnapshot = MiotsuTokenSnapshot & Readonly<{ revokedAt: string | null }>

function parseMiotsuTokenSnapshot(value: unknown): ParsedTokenSnapshot | null {
  if (!isRecord(value)) {
    return null
  }
  const scopes = readStringList(value.scopes)
  const projectIds = value.projectIds === undefined ? [] : readProjectIds(value.projectIds)
  const expiresAt = readTimestamp(value.expiresAt)
  const revokedAt = readTimestamp(value.revokedAt)
  if (!scopes || !projectIds || !expiresAt.ok || !revokedAt.ok) {
    return null
  }
  return {
    scopes,
    projectIds,
    ...(expiresAt.value === undefined ? {} : { expiresAt: expiresAt.value }),
    revokedAt: revokedAt.value ?? null
  }
}

/** Miotsu's TokenDto emits integer project ids; the record keeps their string form. */
function readProjectIds(value: unknown): string[] | null {
  if (!Array.isArray(value)) {
    return null
  }
  const result: string[] = []
  for (const entry of value) {
    let id: string
    if (typeof entry === 'number') {
      if (!Number.isSafeInteger(entry) || entry < 0) {
        return null
      }
      id = String(entry)
    } else if (typeof entry === 'string' && entry.length > 0 && entry.length <= 200) {
      id = entry
    } else {
      return null
    }
    if (!result.includes(id)) {
      result.push(id)
    }
  }
  return result
}

function readStringList(value: unknown): string[] | null {
  if (!Array.isArray(value)) {
    return null
  }
  const result: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.length === 0 || entry.length > 200) {
      return null
    }
    if (!result.includes(entry)) {
      result.push(entry)
    }
  }
  return result
}

type TimestampRead = { ok: true; value: string | null | undefined } | { ok: false }

/** An absent timestamp stays absent; only an explicit `null` means "never". */
function readTimestamp(value: unknown): TimestampRead {
  if (value === undefined) {
    return { ok: true, value: undefined }
  }
  if (value === null) {
    return { ok: true, value: null }
  }
  if (typeof value !== 'string') {
    return { ok: false }
  }
  const at = Date.parse(value)
  return Number.isNaN(at) ? { ok: false } : { ok: true, value: new Date(at).toISOString() }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
