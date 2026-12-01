import type { OrcaProfileAuthStatus } from '../../../../shared/orca-profiles/orca-profiles'

export type ArtifactsPageState =
  | { kind: 'signed-out'; needsReconnect: boolean; configured: boolean }
  | { kind: 'unavailable' }
  | { kind: 'signed-in' }

/** A build without an artifacts service is not upsold as a sign-in problem. */
export function resolveArtifactsPageState(
  authStatus: OrcaProfileAuthStatus | null,
  serviceUnavailable: boolean
): ArtifactsPageState {
  if (authStatus?.state !== 'connected') {
    return {
      kind: 'signed-out',
      needsReconnect: authStatus?.state === 'reconnect-required',
      configured: authStatus?.configured === true
    }
  }
  return serviceUnavailable ? { kind: 'unavailable' } : { kind: 'signed-in' }
}
