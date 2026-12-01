import type { SaelixConnectManifest } from '../../../shared/saelix-connect/discovery-manifest'
import type { MiotsuLevel } from '../../../shared/miotsu/miotsu-credential-types'
import { miotsuLevelForManifest } from './miotsu-connection-records'

/** The scope the verification read exercises. */
export const MIOTSU_VERIFIED_READ_SCOPE = 'project:read'

export type MiotsuVerifiedAccess = Readonly<{
  scopes: readonly string[]
  level: MiotsuLevel
}>

/**
 * The protocol has no token-introspection route, so verification can only prove the scope of the
 * read it performs. A successful project page proves `project:read`; the effective level is the
 * highest level that read supports, never the manifest's advertised write scopes.
 */
export function verifiedAccessFromProjectsPage(
  manifest: SaelixConnectManifest,
  value: unknown
): MiotsuVerifiedAccess | null {
  if (!isProjectPage(value)) {
    return null
  }
  return {
    scopes: [MIOTSU_VERIFIED_READ_SCOPE],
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
