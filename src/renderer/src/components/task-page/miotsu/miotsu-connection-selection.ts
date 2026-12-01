import type { MiotsuConnectionStatus } from '../../../../../shared/miotsu/miotsu-credential-types'
import type { MiotsuSelection } from '@/runtime/miotsu/runtime-miotsu-issue-client'

export function miotsuSelectionOf(
  connection: MiotsuConnectionStatus | null | undefined
): MiotsuSelection | null {
  return connection
    ? {
        installationId: connection.installationId,
        apiOrigin: connection.apiOrigin,
        account: connection.account
      }
    : null
}

export function miotsuConnectionKey(connection: MiotsuConnectionStatus): string {
  return JSON.stringify([connection.installationId, connection.apiOrigin, connection.account])
}
