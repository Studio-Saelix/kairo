import type {
  MiotsuConnectionStatus,
  MiotsuCredentialError,
  MiotsuCredentialProtection
} from '../../../../../shared/miotsu/miotsu-credential-types'

export type MiotsuTokenState = 'connected' | 'rejected' | 'expired' | 'missing'

export type MiotsuConnectionCard = Readonly<{
  connection: MiotsuConnectionStatus
  shortInstallationId: string
  tokenLabel: string
  /** False when there is no readable sealed token, including an unavailable keychain. */
  canVerify: boolean
}>

export type MiotsuCardState =
  | { kind: 'checking' }
  | {
      kind: 'keychain-unavailable'
      reason: string
      connections: readonly MiotsuConnectionCard[]
    }
  | { kind: 'failed'; error: MiotsuCredentialError }
  | { kind: 'disconnected' }
  | { kind: 'connected'; connections: readonly MiotsuConnectionCard[] }

export function resolveMiotsuCardState(input: {
  checking: boolean
  connections: readonly MiotsuConnectionStatus[]
  protection: MiotsuCredentialProtection | null
  statusError?: MiotsuCredentialError | null
}): MiotsuCardState {
  if (input.checking) {
    return { kind: 'checking' }
  }
  const keychainUnavailable = input.protection?.kind === 'unavailable'
  const connections = input.connections.map((connection) => ({
    connection,
    shortInstallationId: shortMiotsuInstallationId(connection.installationId),
    tokenLabel: connection.tokenPrefix ?? 'Not recorded',
    canVerify: !keychainUnavailable && connection.credentialPresent
  }))
  if (input.protection?.kind === 'unavailable') {
    return { kind: 'keychain-unavailable', reason: input.protection.reason, connections }
  }
  if (input.statusError && connections.length === 0) {
    return { kind: 'failed', error: input.statusError }
  }
  if (connections.length === 0) {
    return { kind: 'disconnected' }
  }
  return { kind: 'connected', connections }
}

/**
 * A 401 cannot distinguish a revoked token from an expired one, so an explicit expiry settles it and
 * everything else is reported as rejected rather than claiming evidence Kairo does not have. A
 * successful verify outranks a stale recorded expiry. REQ-037.
 */
export function resolveMiotsuTokenState(
  connection: MiotsuConnectionStatus,
  error?: MiotsuCredentialError | null,
  verified = false
): MiotsuTokenState {
  if (verified) {
    return 'connected'
  }
  const reference = connection.lastVerifiedAt ?? connection.connectedAt
  const expired =
    connection.expiresAt !== null && Date.parse(connection.expiresAt) <= Date.parse(reference)
  if (error?.code === 'reauth_required') {
    return expired ? 'expired' : 'rejected'
  }
  if (!connection.credentialPresent) {
    return 'missing'
  }
  return expired ? 'expired' : 'connected'
}

export function shortMiotsuInstallationId(installationId: string): string {
  return installationId.length <= 8 ? installationId : installationId.slice(0, 8)
}
