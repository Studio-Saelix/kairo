import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { KAIRO_CLOUD_CONFIGURED, resolveKairoCloudApiUrl } from '../../shared/kairo-cloud-policy'

const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '[::1]']

function isPackaged(): boolean {
  try {
    return getAppEnvironment().isPackaged()
  } catch {
    return false
  }
}

// The artifact API lives on the Kairo Cloud origin. A separate origin is only accepted for local
// development, where it is loopback; a Kairo or third-party host is always refused.
export function resolveArtifactCloudApiUrl(
  override?: string,
  env: NodeJS.ProcessEnv = process.env,
  packaged = isPackaged()
): string {
  const kairoOrigin = resolveKairoCloudApiUrl(env, packaged)
  const candidate = override?.trim() || env.KAIRO_ARTIFACTS_API_URL?.trim()
  const url = new URL(candidate || kairoOrigin)
  const loopback = LOOPBACK_HOSTS.includes(url.hostname)
  const devLoopback = loopback && !packaged
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && devLoopback)) {
    throw new Error('Artifact API URLs must use HTTPS; local development may use loopback HTTP.')
  }
  if (url.host !== new URL(kairoOrigin).host && !devLoopback) {
    throw new Error('Artifact API URLs must use the Kairo Cloud origin; only loopback may differ.')
  }
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Artifact API URL must be an origin without credentials, paths, or parameters.')
  }
  return url.origin
}

export function allowsArtifactCloudAuthOverride(
  env: NodeJS.ProcessEnv = process.env,
  packaged = isPackaged()
): boolean {
  return KAIRO_CLOUD_CONFIGURED && env.NODE_ENV !== 'production' && !packaged
}
