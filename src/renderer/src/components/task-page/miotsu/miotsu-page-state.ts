import type {
  MiotsuConnectionStatus,
  MiotsuCredentialError
} from '../../../../../shared/miotsu/miotsu-credential-types'
import {
  resolveMiotsuTokenState,
  type MiotsuTokenState
} from '../../integrations/task-trackers/miotsu-card-state'

export type MiotsuPageState =
  | { kind: 'checking' }
  | { kind: 'disconnected' }
  | { kind: 'token-unusable'; connection: MiotsuConnectionStatus; token: MiotsuTokenState }
  | { kind: 'list-error'; connection: MiotsuConnectionStatus; error: MiotsuCredentialError }
  | { kind: 'ready'; connection: MiotsuConnectionStatus }

const AUTH_FAILURE_CODES: ReadonlySet<string> = new Set([
  'credential_missing',
  'reauth_required',
  'authentication_unavailable',
  'forbidden',
  'insufficient_scope'
])

export function isMiotsuAuthFailure(error: MiotsuCredentialError | null | undefined): boolean {
  return error !== null && error !== undefined && AUTH_FAILURE_CODES.has(error.code)
}

/** The task page and the settings card must agree on what a connection state means. REQ-037. */
export function resolveMiotsuPageState(input: {
  statusReady: boolean
  connection: MiotsuConnectionStatus | null
  listError?: MiotsuCredentialError | null
  now?: number
}): MiotsuPageState {
  if (!input.statusReady) {
    return { kind: 'checking' }
  }
  if (input.connection === null) {
    return { kind: 'disconnected' }
  }
  const token = resolveMiotsuTokenState(
    input.connection,
    isMiotsuAuthFailure(input.listError) ? input.listError : null,
    input.now
  )
  if (token !== 'connected') {
    return { kind: 'token-unusable', connection: input.connection, token }
  }
  if (input.listError && isMiotsuAuthFailure(input.listError)) {
    return { kind: 'list-error', connection: input.connection, error: input.listError }
  }
  return { kind: 'ready', connection: input.connection }
}
