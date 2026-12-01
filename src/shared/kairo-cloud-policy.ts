import { cleanCloudServiceUrl } from './network/cloud-service-url'

/**
 * Kairo Cloud is Studio Saelix's own service; these endpoints are placeholders until the owner
 * approves the host. Nothing here may resolve to an Orca-operated endpoint.
 */
export const KAIRO_CLOUD_DEFAULT_ORIGIN = 'https://kairo.saelix.com'

export const KAIRO_CLOUD_CLIENT_ID = 'orca-desktop'

export const KAIRO_CLOUD_SCOPE = 'openid profile email offline_access'

type KairoCloudBuild = {
  configured?: boolean
  apiUrl?: string
  connectorUrl?: string
}

declare global {
  // Injected by electron.vite.config.ts; absent in tests and other hosts.
  var KAIRO_CLOUD_CONFIGURED_BUILD: boolean | undefined
  var KAIRO_CLOUD_API_URL_BUILD: string | undefined
  var KAIRO_CLOUD_CONNECTOR_URL_BUILD: string | undefined
  // Vitest fallback: test transforms do not apply the build defines.
  var __KAIRO_CLOUD_BUILD__: KairoCloudBuild | undefined
}

function readBuildFlag(): boolean {
  if (typeof KAIRO_CLOUD_CONFIGURED_BUILD !== 'undefined') {
    return KAIRO_CLOUD_CONFIGURED_BUILD === true
  }
  return globalThis.__KAIRO_CLOUD_BUILD__?.configured === true
}

function readBuildEndpoint(name: 'api' | 'connector'): string | undefined {
  if (name === 'api') {
    return typeof KAIRO_CLOUD_API_URL_BUILD !== 'undefined'
      ? KAIRO_CLOUD_API_URL_BUILD
      : globalThis.__KAIRO_CLOUD_BUILD__?.apiUrl
  }
  return typeof KAIRO_CLOUD_CONNECTOR_URL_BUILD !== 'undefined'
    ? KAIRO_CLOUD_CONNECTOR_URL_BUILD
    : globalThis.__KAIRO_CLOUD_BUILD__?.connectorUrl
}

function buildEndpoint(name: 'api' | 'connector'): string {
  const compiled = cleanCloudServiceUrl(readBuildEndpoint('api'), false)
  if (name === 'api') {
    return compiled ?? KAIRO_CLOUD_DEFAULT_ORIGIN
  }
  // Unless the connector has its own compiled endpoint, it shares the API's origin.
  return (
    cleanCloudServiceUrl(readBuildEndpoint('connector'), false) ??
    compiled ??
    KAIRO_CLOUD_DEFAULT_ORIGIN
  )
}

function resolveEndpoint(
  name: 'api' | 'connector',
  envValue: string | undefined,
  packaged: boolean
): string {
  const compiled = buildEndpoint(name)
  if (packaged) {
    return compiled
  }
  return cleanCloudServiceUrl(envValue, true) ?? compiled
}

/**
 * Compile-time switch, off in every build until a release sets KAIRO_CLOUD_CONFIGURED=1 after the
 * service is deployed and the owner has approved the endpoint. Off means the desktop behaves exactly
 * as it does today: no Kairo sign-in, no connector traffic, Orca features still gated off.
 */
export const KAIRO_CLOUD_CONFIGURED = readBuildFlag()

export function resolveKairoCloudApiUrl(env: NodeJS.ProcessEnv, packaged: boolean): string {
  return resolveEndpoint('api', env.KAIRO_CLOUD_API_URL, packaged)
}

export function resolveKairoCloudConnectorUrl(env: NodeJS.ProcessEnv, packaged: boolean): string {
  return resolveEndpoint('connector', env.KAIRO_CLOUD_CONNECTOR_URL, packaged)
}
