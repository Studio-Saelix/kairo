import type { SaelixConnectManifest } from '../saelix-connect/discovery-manifest'
import type { MiotsuAuthenticationPin, MiotsuPendingConfirmation } from './miotsu-connection-types'

/** Consumer-side credential and connection outcomes; the protocol codes stay in discovery. */
export const MIOTSU_CREDENTIAL_ERROR_CODES = [
  'invalid_request',
  'keychain_unavailable',
  'credential_unreadable',
  'credential_missing',
  'discovery_failed',
  'confirmation_required',
  'authentication_unavailable',
  'reauth_required',
  'insufficient_scope',
  'forbidden',
  'not_visible',
  'conflict',
  'precondition_failed',
  'precondition_required',
  'unprocessable',
  'rate_limited',
  'server_error',
  'transport',
  'redirect_rejected',
  'invalid_response',
  'connection_not_found',
  'ambiguous_connection',
  'revocation_failed',
  'storage_failed',
  'execution_unavailable',
  'unsupported_capability',
  'objective_refused',
  'objective_state'
] as const

export type MiotsuCredentialErrorCode = (typeof MIOTSU_CREDENTIAL_ERROR_CODES)[number]

/** A typed failure the UI and CLI can explain. It never carries a token or a request header. */
export type MiotsuCredentialError = {
  code: MiotsuCredentialErrorCode
  message: string
  /** HTTP status when the failure came from an API response. */
  status?: number
  /** Discovery or API error code, never a response body. */
  detail?: string
  /** The Execution Profile's `details.rejectionCode`, when the error envelope carries one. */
  rejectionCode?: string
  /** The issue version the server holds after a 412 conflict, from a re-read. */
  currentVersion?: number
  retryable?: boolean
  /** The server's `Retry-After` delay for a 429, in seconds. */
  retryAfterSeconds?: number
  confirmations?: readonly MiotsuPendingConfirmation[]
}

/** Credentials are isolated per `(installation.id, API origin, account)`. REQ-054. */
export type MiotsuCredentialKey = Readonly<{
  installationId: string
  apiOrigin: string
  account: string
}>

/** The highest conformance level the advertised manifest supports. */
export type MiotsuLevel = 1 | 2 | 3 | 4

export type MiotsuCredentialProtection =
  | { kind: 'os-keychain' }
  | { kind: 'unavailable'; reason: string; code: 'keychain_unavailable' }

export type MiotsuConnectionStatus = Readonly<{
  installationId: string
  apiOrigin: string
  account: string
  application: Readonly<{ id: string; name: string; version?: string }>
  apiBaseUrl: string
  webOrigin: string
  /** The manifest web base, used to build the Miotsu token-settings link. */
  webBaseUrl: string
  level: MiotsuLevel
  /** The token's introspected scopes; write gating reads them, never the manifest's. */
  scopes: readonly string[]
  /** The projects the introspected token is restricted to; empty means every visible project. */
  projectIds: readonly string[]
  /** The capabilities the instance's manifest advertises; gating reads them, never infers them. */
  capabilities: readonly Readonly<{ name: string; version: number }>[]
  /** True when the manifest advertises the planning profile a task page needs. REQ-018. */
  planningProfilePresent: boolean
  /** True when the manifest advertises the Execution Profile; gating still reads capabilities. */
  executionProfilePresent: boolean
  /** The advertised execution profile version, or null when it is absent. */
  executionProfileVersion: string | null
  /** A short display prefix; never the token, and null when the token was too short to show. */
  tokenPrefix: string | null
  expiresAt: string | null
  connectedAt: string
  lastVerifiedAt: string | null
  credentialPresent: boolean
}>

export type MiotsuVerification = Readonly<{
  status: MiotsuConnectionStatus
  identity: Readonly<{
    installationId: string
    apiOrigin: string
    account: string
    applicationId: string
    applicationName: string
  }>
  scopes: readonly string[]
  projectIds: readonly string[]
  level: MiotsuLevel
  expiresAt: string | null
  capabilities: readonly Readonly<{ name: string; version: number }>[]
}>

export type MiotsuConnectArgs = Readonly<{
  baseUrl: string
  token: string
  account?: string
  /** The token expiry, when the caller created the token and knows it. */
  expiresAt?: string | null
  allowLoopbackHttp?: boolean
  confirmApiOrigin?: boolean
  confirmAuthentication?: boolean
}>

export type MiotsuStatusArgs = Readonly<{ account?: string }>

export type MiotsuSelectionArgs = Readonly<{
  installationId?: string
  apiOrigin?: string
  account?: string
}>

export type MiotsuConnectResult =
  | { ok: true; status: MiotsuConnectionStatus }
  | { ok: false; error: MiotsuCredentialError }

export type MiotsuStatusResult =
  | {
      ok: true
      connections: readonly MiotsuConnectionStatus[]
      credentialProtection: MiotsuCredentialProtection
    }
  | { ok: false; error: MiotsuCredentialError }

export type MiotsuDisconnectResult =
  | {
      ok: true
      revoked: boolean
      connection: Readonly<{ installationId: string; apiOrigin: string; account: string }>
      /** The connection record was removed even though its sealed token could not be decrypted. */
      credentialUnreadable?: true
      /** False when the sealed copy could not be removed after an unreadable token. */
      tokenDeleted?: false
    }
  | {
      ok: false
      error: MiotsuCredentialError
      /** The connection record remains so the user can reconnect. */
      connectionKept: true
      /** The sealed local copy was deleted even though the server did not confirm revocation. */
      tokenDeleted: boolean
    }

export type MiotsuVerifyResult =
  | { ok: true; verification: MiotsuVerification }
  | { ok: false; error: MiotsuCredentialError }

export type MiotsuStoredConnection = Readonly<{
  version: 1
  installationId: string
  apiOrigin: string
  account: string
  apiBaseUrl: string
  manifestOrigin: string
  webOrigin: string
  loopbackHttp: boolean
  /** True when the user confirmed a cross-origin API at connect time. */
  confirmedApiOrigin: boolean
  authentication: MiotsuAuthenticationPin
  pinnedAddresses: Readonly<Record<string, readonly string[]>>
  level: MiotsuLevel
  /** The scopes `/tokens/current` reported at connect or the last verify. */
  scopes: readonly string[]
  /** The projects `/tokens/current` restricted the token to; empty means unrestricted. */
  projectIds: readonly string[]
  tokenPrefix: string | null
  expiresAt: string | null
  connectedAt: string
  lastVerifiedAt: string | null
  manifest: SaelixConnectManifest
}>
