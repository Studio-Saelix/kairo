import { getOrcaCloudAuthConfig } from '../../orca-profiles/cloud-auth/profile-cloud-auth-config'

export function allowedAccountUrl(value: string, consoleOrigin?: string): string | null {
  const state = getOrcaCloudAuthConfig()
  if (!state.configured || !URL.canParse(value)) {
    return null
  }
  const url = new URL(value)
  if (url.username || url.password || (url.protocol !== 'https:' && url.protocol !== 'http:')) {
    return null
  }
  const { config } = state
  const authorize = new URL(config.authorizeEndpoint)
  const allowed =
    (url.origin === authorize.origin && url.pathname === authorize.pathname) ||
    url.origin === new URL(config.apiBaseUrl).origin ||
    (url.protocol === 'https:' && url.origin === consoleOrigin)
  return allowed ? url.href : null
}
