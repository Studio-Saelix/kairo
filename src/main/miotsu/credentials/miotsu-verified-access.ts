import type { SaelixConnectManifest } from '../../../shared/saelix-connect/discovery-manifest'
import type { MiotsuLevel } from '../../../shared/miotsu/miotsu-credential-types'
import { miotsuLevelForManifest } from './miotsu-connection-records'

export type MiotsuVerifiedAccess = Readonly<{
  level: MiotsuLevel
}>

/**
 * The project read proves the token reaches the API; scopes come from `/tokens/current`. The
 * manifest decides the level this read supports, never the manifest's advertised write scopes.
 */
export function verifiedAccessFromProjectsPage(
  manifest: SaelixConnectManifest,
  value: unknown
): MiotsuVerifiedAccess | null {
  if (!isProjectPage(value)) {
    return null
  }
  return {
    level: miotsuLevelForManifest(manifest) === 1 ? 1 : 2
  }
}

function isProjectPage(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    'items' in value &&
    Array.isArray(value.items)
  )
}
