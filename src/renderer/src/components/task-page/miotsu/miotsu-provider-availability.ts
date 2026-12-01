import type { MiotsuConnectionStatus } from '../../../../../shared/miotsu/miotsu-credential-types'

/**
 * The provider switcher shows Miotsu only for a connection that was verified and whose manifest
 * advertises the planning profile. A revoked token keeps that record, so the page can explain the
 * failure instead of silently listing nothing. REQ-018.
 */
export function findMiotsuTaskConnection(
  connections: readonly MiotsuConnectionStatus[]
): MiotsuConnectionStatus | null {
  return (
    connections.find(
      (connection) => connection.planningProfilePresent && connection.lastVerifiedAt !== null
    ) ?? null
  )
}
