import type {
  MiotsuSelectionArgs,
  MiotsuStoredConnection
} from '../../../shared/miotsu/miotsu-credential-types'
import type { MiotsuCredentialStore } from '../credentials/miotsu-credential-store'
import type { ConnectionPick } from './miotsu-push-service-types'

/** One connection, none, or an explicit refusal when the selection is ambiguous. */
export async function pickMiotsuPushConnection(
  store: Pick<MiotsuCredentialStore, 'listConnections'>,
  selection: MiotsuSelectionArgs
): Promise<ConnectionPick> {
  const connections = await store.listConnections().catch(() => [])
  const matching = connections.filter(
    (connection: MiotsuStoredConnection) =>
      (selection.installationId === undefined ||
        connection.installationId === selection.installationId) &&
      (selection.apiOrigin === undefined || connection.apiOrigin === selection.apiOrigin) &&
      (selection.account === undefined || connection.account === selection.account)
  )
  if (matching.length === 0) {
    return { kind: 'none' }
  }
  if (matching.length > 1) {
    return { kind: 'ambiguous', connections: matching }
  }
  return { kind: 'one', connection: matching[0] }
}
