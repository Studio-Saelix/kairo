import type {
  MiotsuCredentialError,
  MiotsuSelectionArgs,
  MiotsuStoredConnection
} from '../../../shared/miotsu/miotsu-credential-types'
import type { MiotsuConnectionIdentity } from '../../../shared/miotsu/miotsu-issue-types'
import type { MiotsuApiTransport } from '../credentials/miotsu-api-client'
import type { MiotsuCredentialStore } from '../credentials/miotsu-credential-store'
import {
  resolveMiotsuTarget,
  type MiotsuConnectionLookup
} from '../credentials/miotsu-connection-target'
import type { MiotsuReaderAccess } from './miotsu-issue-reference'

/** The one credential path reads and writes share; there is no second auth surface. */
export type MiotsuIssueOpened =
  | {
      ok: true
      access: MiotsuReaderAccess
      connection: MiotsuConnectionIdentity
    }
  | { ok: false; error: MiotsuCredentialError }

export type MiotsuIssueAccessOptions = Readonly<{
  store: MiotsuCredentialStore
  apiTransport?: MiotsuApiTransport
}>

export async function openMiotsuIssueAccess(
  options: MiotsuIssueAccessOptions,
  args: MiotsuSelectionArgs
): Promise<MiotsuIssueOpened> {
  const lookup: MiotsuConnectionLookup = { store: options.store }
  const target = await resolveMiotsuTarget(lookup, args)
  if (!target.ok) {
    return target
  }
  let token: string | null
  try {
    token = await options.store.readToken({
      installationId: target.connection.installationId,
      apiOrigin: target.connection.apiOrigin,
      account: target.connection.account
    })
  } catch {
    return {
      ok: false,
      error: {
        code: 'storage_failed',
        message: 'Kairo could not read the Miotsu token from the credential store.'
      }
    }
  }
  if (token === null) {
    return {
      ok: false,
      error: {
        code: 'credential_missing',
        message: 'Kairo has no saved token for this Miotsu connection. Connect again.'
      }
    }
  }
  return {
    ok: true,
    connection: identityOf(target.connection),
    access: {
      connection: target.connection,
      token,
      ...(options.apiTransport === undefined ? {} : { transport: options.apiTransport })
    }
  }
}

export function identityOf(connection: MiotsuStoredConnection): MiotsuConnectionIdentity {
  return {
    installationId: connection.installationId,
    apiOrigin: connection.apiOrigin,
    account: connection.account
  }
}
