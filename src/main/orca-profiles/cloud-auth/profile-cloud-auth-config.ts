import {
  cleanCloudServiceUrl as cleanUrl,
  cleanCloudServiceOrigin as cleanOrigin
} from '../../../shared/network/cloud-service-url'
import { resolvePushGatewayOrigin } from '../../runtime/push/push-gateway-origin'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  ORCA_HOSTED_CLOUD_CONFIGURED,
  ORCA_HOSTED_CLOUD_UNAVAILABLE_MESSAGE
} from '../../../shared/orca-cloud-policy'
import {
  KAIRO_CLOUD_CLIENT_ID,
  KAIRO_CLOUD_CONFIGURED,
  KAIRO_CLOUD_SCOPE,
  resolveKairoCloudApiUrl
} from '../../../shared/kairo-cloud-policy'
import { isDeviceManaged } from '../managed-policy/managed-policy-state'

export type OrcaCloudAuthConfig = {
  apiBaseUrl: string
  authorizeEndpoint: string
  sessionEndpoint: string
  refreshEndpoint: string
  capabilitiesEndpoint: string
  profileEndpoint: string
  orgEndpoint: string
  logoutEndpoint: string
  relayTokenEndpoint: string
  connectorTokenEndpoint: string
  relayDirectorUrl: string
  clientId: string
  scope: string
}

const DEFAULT_SCOPE = 'openid profile email offline_access'
const PRODUCTION_API_BASE_URL = 'https://login.onorca.dev'
const PRODUCTION_CLIENT_ID = 'orca-desktop'
const PRODUCTION_RELAY_DIRECTOR_URL = 'https://relay.onorca.dev'

// Packaged main omits NODE_ENV; use packaged status to gate development auth overrides.
// No installed environment (a bare Node import) reads as unpackaged, as Electron's absent `app` did.
export function isPackagedOrcaBuild(): boolean {
  return hasAppEnvironment() && getAppEnvironment().isPackaged()
}

function endpoint(baseUrl: string, path: string): string {
  return new URL(path, `${baseUrl}/`).toString()
}

function kairoCloudAuthConfig(apiBaseUrl: string): OrcaCloudAuthConfig {
  return {
    apiBaseUrl,
    authorizeEndpoint: endpoint(apiBaseUrl, '/v1/desktop/auth/authorize'),
    sessionEndpoint: endpoint(apiBaseUrl, '/v1/desktop/auth/session'),
    refreshEndpoint: endpoint(apiBaseUrl, '/v1/desktop/auth/refresh'),
    capabilitiesEndpoint: endpoint(apiBaseUrl, '/v1/desktop/auth/capabilities'),
    profileEndpoint: endpoint(apiBaseUrl, '/v1/desktop/auth/profile'),
    orgEndpoint: endpoint(apiBaseUrl, '/v1/desktop/auth/org'),
    logoutEndpoint: endpoint(apiBaseUrl, '/v1/desktop/auth/logout'),
    relayTokenEndpoint: endpoint(apiBaseUrl, '/v1/desktop/auth/relay-token'),
    connectorTokenEndpoint: endpoint(apiBaseUrl, '/v1/desktop/auth/connector-token'),
    relayDirectorUrl: new URL(apiBaseUrl).origin,
    clientId: KAIRO_CLOUD_CLIENT_ID,
    scope: KAIRO_CLOUD_SCOPE
  }
}

export function getOrcaCloudAuthConfig(
  env: NodeJS.ProcessEnv = process.env,
  packaged: boolean = isPackagedOrcaBuild(),
  managed: boolean = isDeviceManaged()
): { configured: true; config: OrcaCloudAuthConfig } | { configured: false; setupMessage: string } {
  // Packaged managed builds pin first-party endpoints so local env vars cannot spoof the cloud service.
  const effectiveEnv: NodeJS.ProcessEnv = packaged && managed ? {} : env
  if (KAIRO_CLOUD_CONFIGURED) {
    return {
      configured: true,
      config: kairoCloudAuthConfig(resolveKairoCloudApiUrl(effectiveEnv, packaged))
    }
  }
  if (!ORCA_HOSTED_CLOUD_CONFIGURED) {
    return { configured: false, setupMessage: ORCA_HOSTED_CLOUD_UNAVAILABLE_MESSAGE }
  }
  // Plain HTTP token endpoints are development-only.
  const allowLoopbackHttp = !packaged
  const cleanEndpointUrl = (value: string | undefined): string | null =>
    cleanUrl(value, allowLoopbackHttp)
  const configuredApiBaseUrl = effectiveEnv.ORCA_CLOUD_API_URL?.trim()
  // Packaged builds need defaults; first-party endpoints and public client IDs are not secrets.
  const apiBaseUrl = configuredApiBaseUrl
    ? cleanEndpointUrl(configuredApiBaseUrl)
    : packaged
      ? PRODUCTION_API_BASE_URL
      : null
  const clientId =
    effectiveEnv.ORCA_CLOUD_CLIENT_ID?.trim() || (packaged ? PRODUCTION_CLIENT_ID : undefined)
  if (!apiBaseUrl || !clientId) {
    return {
      configured: false,
      setupMessage: 'Kairo Cloud sign-in is not configured for this build.'
    }
  }

  const authBaseUrl = cleanEndpointUrl(effectiveEnv.ORCA_CLOUD_AUTH_URL) ?? apiBaseUrl
  return {
    configured: true,
    config: {
      apiBaseUrl,
      authorizeEndpoint:
        cleanEndpointUrl(effectiveEnv.ORCA_CLOUD_AUTHORIZE_URL) ??
        endpoint(authBaseUrl, '/v1/desktop/auth/authorize'),
      sessionEndpoint:
        cleanEndpointUrl(effectiveEnv.ORCA_CLOUD_SESSION_URL) ??
        endpoint(apiBaseUrl, '/v1/desktop/auth/session'),
      refreshEndpoint:
        cleanEndpointUrl(effectiveEnv.ORCA_CLOUD_REFRESH_URL) ??
        endpoint(apiBaseUrl, '/v1/desktop/auth/refresh'),
      capabilitiesEndpoint:
        cleanEndpointUrl(effectiveEnv.ORCA_CLOUD_CAPABILITIES_URL) ??
        endpoint(apiBaseUrl, '/v1/desktop/auth/capabilities'),
      profileEndpoint:
        cleanEndpointUrl(effectiveEnv.ORCA_CLOUD_PROFILE_URL) ??
        endpoint(apiBaseUrl, '/v1/desktop/auth/profile'),
      orgEndpoint:
        cleanEndpointUrl(effectiveEnv.ORCA_CLOUD_ORG_URL) ??
        endpoint(apiBaseUrl, '/v1/desktop/auth/org'),
      logoutEndpoint:
        cleanEndpointUrl(effectiveEnv.ORCA_CLOUD_LOGOUT_URL) ??
        endpoint(apiBaseUrl, '/v1/desktop/auth/logout'),
      relayTokenEndpoint:
        cleanEndpointUrl(effectiveEnv.ORCA_CLOUD_RELAY_TOKEN_URL) ??
        endpoint(apiBaseUrl, '/v1/desktop/auth/relay-token'),
      connectorTokenEndpoint:
        cleanEndpointUrl(effectiveEnv.ORCA_CLOUD_CONNECTOR_TOKEN_URL) ??
        endpoint(apiBaseUrl, '/v1/desktop/auth/connector-token'),
      relayDirectorUrl:
        cleanOrigin(effectiveEnv.ORCA_RELAY_URL, allowLoopbackHttp) ??
        PRODUCTION_RELAY_DIRECTOR_URL,
      clientId,
      scope: effectiveEnv.ORCA_CLOUD_AUTH_SCOPE?.trim() || DEFAULT_SCOPE
    }
  }
}

/** Host-key authentication keeps phone push available without a signed-in account. */
export function getOrcaPushGatewayUrl(
  env: NodeJS.ProcessEnv = process.env,
  packaged: boolean = isPackagedOrcaBuild()
): string | null {
  return ORCA_HOSTED_CLOUD_CONFIGURED ? resolvePushGatewayOrigin(env, packaged) : null
}

export function allowsPlaintextOrcaCloudSession(
  env: NodeJS.ProcessEnv = process.env,
  packaged: boolean = isPackagedOrcaBuild()
): boolean {
  return (
    ORCA_HOSTED_CLOUD_CONFIGURED &&
    env.ORCA_CLOUD_ALLOW_PLAINTEXT_SESSION === '1' &&
    env.NODE_ENV !== 'production' &&
    !packaged
  )
}

export function isOrcaCloudDevAuthEnabled(
  env: NodeJS.ProcessEnv = process.env,
  packaged: boolean = isPackagedOrcaBuild()
): boolean {
  return (
    ((ORCA_HOSTED_CLOUD_CONFIGURED && env.ORCA_CLOUD_DEV_AUTH === '1') ||
      (KAIRO_CLOUD_CONFIGURED && env.KAIRO_CLOUD_DEV_AUTH === '1')) &&
    env.NODE_ENV !== 'production' &&
    !packaged
  )
}
