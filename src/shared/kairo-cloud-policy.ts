import kairoCloudDefaultOrigin from './kairo-cloud-default-origin.json'
import { cleanCloudServiceOrigin, cleanCloudServiceUrl } from './network/cloud-service-url'

/**
 * Kairo Cloud is Studio Saelix's own service; these endpoints are placeholders until the owner
 * approves the host. Nothing here may resolve to a Kairo-operated endpoint.
 */
export const KAIRO_CLOUD_DEFAULT_ORIGIN = kairoCloudDefaultOrigin.origin

export const KAIRO_CLOUD_CLIENT_ID = 'orca-desktop'

export const KAIRO_CLOUD_SCOPE = 'openid profile email offline_access'

/** Shown when a Cloud surface is used by a build with no Kairo Cloud service behind it. */
export const KAIRO_CLOUD_UNAVAILABLE_MESSAGE = 'Kairo Cloud is not configured in this build.'

type KairoCloudBuild = {
  configured?: boolean
  apiUrl?: string
  connectorUrl?: string
}

declare global {
  // Injected by every production bundler; absent in tests and other hosts.
  var KAIRO_CLOUD_CONFIGURED_BUILD: boolean | undefined
  var KAIRO_CLOUD_API_URL_BUILD: string | undefined
  var KAIRO_CLOUD_CONNECTOR_URL_BUILD: string | undefined
  // True only in the test runner, so production bundles never read the global override.
  var KAIRO_CLOUD_TEST_BUILD_OVERRIDE_BUILD: boolean | undefined
  // Vitest fallback: test transforms do not apply the build defines.
  var __KAIRO_CLOUD_BUILD__: KairoCloudBuild | undefined
}

function testBuild(): KairoCloudBuild | undefined {
  return typeof KAIRO_CLOUD_TEST_BUILD_OVERRIDE_BUILD !== 'undefined' &&
    KAIRO_CLOUD_TEST_BUILD_OVERRIDE_BUILD === true
    ? globalThis.__KAIRO_CLOUD_BUILD__
    : undefined
}

function readBuildFlag(): boolean {
  if (typeof KAIRO_CLOUD_CONFIGURED_BUILD !== 'undefined') {
    return KAIRO_CLOUD_CONFIGURED_BUILD === true
  }
  return testBuild()?.configured === true
}

function readBuildEndpoint(name: 'api' | 'connector'): string | undefined {
  if (name === 'api') {
    return typeof KAIRO_CLOUD_API_URL_BUILD !== 'undefined'
      ? KAIRO_CLOUD_API_URL_BUILD
      : testBuild()?.apiUrl
  }
  return typeof KAIRO_CLOUD_CONNECTOR_URL_BUILD !== 'undefined'
    ? KAIRO_CLOUD_CONNECTOR_URL_BUILD
    : testBuild()?.connectorUrl
}

function buildEndpoint(name: 'api' | 'connector'): string {
  const compiledApi = cleanCloudServiceUrl(readBuildEndpoint('api'), false)
  if (name === 'api') {
    return compiledApi ?? KAIRO_CLOUD_DEFAULT_ORIGIN
  }
  // Unless the connector has its own compiled endpoint, it shares the API's origin.
  return (
    cleanCloudServiceOrigin(readBuildEndpoint('connector'), false) ??
    cleanCloudServiceOrigin(readBuildEndpoint('api'), false) ??
    KAIRO_CLOUD_DEFAULT_ORIGIN
  )
}

const warnedInvalidOverrides = new Set<'api' | 'connector'>()

function warnInvalidOverride(name: 'api' | 'connector', value: string): void {
  if (warnedInvalidOverrides.has(name)) {
    return
  }
  warnedInvalidOverrides.add(name)
  console.warn(
    `[kairo-cloud] Ignoring invalid ${name} override ${JSON.stringify(value)}; using the compiled endpoint.`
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
  if (!envValue?.trim()) {
    return compiled
  }
  const cleaned =
    name === 'connector'
      ? cleanCloudServiceOrigin(envValue, true)
      : cleanCloudServiceUrl(envValue, true)
  if (!cleaned) {
    warnInvalidOverride(name, envValue)
  }
  return cleaned ?? compiled
}

/**
 * Compile-time switch, off in every build until a release sets KAIRO_CLOUD_CONFIGURED=1 after the
 * service is deployed and the owner has approved the endpoint. Off means the desktop behaves exactly
 * as it does today: no Kairo sign-in, no connector traffic, Kairo features still gated off.
 */
export const KAIRO_CLOUD_CONFIGURED = readBuildFlag()

export function resolveKairoCloudApiUrl(env: NodeJS.ProcessEnv, packaged: boolean): string {
  return resolveEndpoint('api', env.KAIRO_CLOUD_API_URL, packaged)
}

/** The compiled API origin. Shared code that runs without a process environment uses this. */
export function compiledKairoCloudApiUrl(): string {
  return buildEndpoint('api')
}

export function resolveKairoCloudConnectorUrl(env: NodeJS.ProcessEnv, packaged: boolean): string {
  return resolveEndpoint('connector', env.KAIRO_CLOUD_CONNECTOR_URL, packaged)
}
