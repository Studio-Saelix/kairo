import type {
  MiotsuCredentialError,
  MiotsuSelectionArgs,
  MiotsuStoredConnection
} from '../../../shared/miotsu/miotsu-credential-types'
import {
  invalidRequest,
  normalizeMiotsuAccount,
  normalizeSelectionOrigin
} from './miotsu-connection-input'

/** Only what target resolution needs; the issue reader reuses this without owning a service. */
export type MiotsuConnectionLookup = Readonly<{
  store: Readonly<{ listConnections(): Promise<MiotsuStoredConnection[]> }>
}>

/** Resolves one saved connection by installation, API origin and account. */
export async function resolveMiotsuTarget(
  lookup: MiotsuConnectionLookup,
  args: MiotsuSelectionArgs
): Promise<
  { ok: true; connection: MiotsuStoredConnection } | { ok: false; error: MiotsuCredentialError }
> {
  let account: string | undefined
  let apiOrigin: string | undefined
  try {
    account = args.account === undefined ? undefined : normalizeMiotsuAccount(args.account)
    apiOrigin = args.apiOrigin === undefined ? undefined : normalizeSelectionOrigin(args.apiOrigin)
  } catch (error) {
    return { ok: false, error: invalidRequest(error) }
  }
  let connections: MiotsuStoredConnection[]
  try {
    connections = await lookup.store.listConnections()
  } catch {
    return {
      ok: false,
      error: {
        code: 'storage_failed',
        message: 'Kairo could not read the saved Miotsu connections.'
      }
    }
  }
  const matches = connections.filter(
    (connection) =>
      (args.installationId === undefined || connection.installationId === args.installationId) &&
      (apiOrigin === undefined || connection.apiOrigin === apiOrigin) &&
      (account === undefined || connection.account === account)
  )
  if (matches.length === 1) {
    return { ok: true, connection: matches[0] }
  }
  if (matches.length === 0) {
    return {
      ok: false,
      error: {
        code: 'connection_not_found',
        message: 'Kairo has no saved Miotsu connection matching that selection.'
      }
    }
  }
  return {
    ok: false,
    error: {
      code: 'ambiguous_connection',
      message:
        'More than one Miotsu connection matches. Name the installation, API origin or account.'
    }
  }
}
