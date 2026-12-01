import type {
  MiotsuConnectionStatus,
  MiotsuCredentialError,
  MiotsuCredentialProtection
} from '../../../../../shared/miotsu/miotsu-credential-types'

export type MiotsuTokenState = 'connected' | 'revoked' | 'expired' | 'missing'

export type MiotsuConnectionCard = Readonly<{
  connection: MiotsuConnectionStatus
  state: MiotsuTokenState
  shortInstallationId: string
  tokenLabel: string
}>

export type MiotsuCardState =
  | { kind: 'checking' }
  | {
      kind: 'keychain-unavailable'
      reason: string
      connections: readonly MiotsuConnectionCard[]
    }
  | { kind: 'disconnected'; reason: string | null }
  | { kind: 'connected'; connections: readonly MiotsuConnectionCard[] }

export function resolveMiotsuCardState(input: {
  checking: boolean
  connections: readonly MiotsuConnectionStatus[]
  protection: MiotsuCredentialProtection | null
  statusError?: MiotsuCredentialError | null
  verifyError?: MiotsuCredentialError | null
  now?: number
}): MiotsuCardState {
  if (input.checking) {
    return { kind: 'checking' }
  }
  const connections = input.connections.map((connection) => ({
    connection,
    state: resolveMiotsuTokenState(connection, input.verifyError, input.now),
    shortInstallationId: shortMiotsuInstallationId(connection.installationId),
    tokenLabel: connection.tokenPrefix ?? 'Not recorded'
  }))
  if (input.protection?.kind === 'unavailable') {
    return { kind: 'keychain-unavailable', reason: input.protection.reason, connections }
  }
  if (connections.length === 0) {
    return { kind: 'disconnected', reason: input.statusError?.message ?? null }
  }
  return { kind: 'connected', connections }
}

/**
 * A 401 cannot distinguish a revoked token from an expired one, so an explicit expiry settles it and
 * everything else is reported as revoked. The connection record survives either state. REQ-037.
 */
export function resolveMiotsuTokenState(
  connection: MiotsuConnectionStatus,
  error?: MiotsuCredentialError | null,
  now: number = Date.now()
): MiotsuTokenState {
  const expired = connection.expiresAt !== null && Date.parse(connection.expiresAt) <= now
  if (error?.code === 'reauth_required') {
    return expired ? 'expired' : 'revoked'
  }
  if (!connection.credentialPresent) {
    return 'missing'
  }
  return expired ? 'expired' : 'connected'
}

export function shortMiotsuInstallationId(installationId: string): string {
  return installationId.length <= 8 ? installationId : installationId.slice(0, 8)
}
