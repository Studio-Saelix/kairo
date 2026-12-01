import { cleanCloudServiceOrigin } from '../../shared/network/cloud-service-url'
import {
  KAIRO_CLOUD_CONFIGURED,
  resolveKairoCloudConnectorUrl
} from '../../shared/kairo-cloud-policy'

// The connector's canonical host. connector.onorca.dev still serves the same service, so released
// desktops that default to it keep working.
export const DEFAULT_CONNECTOR_ORIGIN = 'https://connector.orca.dev'

export function resolveConnectorOrigin(env: NodeJS.ProcessEnv, packaged: boolean): string {
  if (KAIRO_CLOUD_CONFIGURED) {
    return resolveKairoCloudConnectorUrl(env, packaged)
  }
  return cleanCloudServiceOrigin(env.ORCA_CONNECTOR_URL, !packaged) ?? DEFAULT_CONNECTOR_ORIGIN
}
