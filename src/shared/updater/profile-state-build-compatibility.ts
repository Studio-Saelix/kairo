import { hasReachedAppVersion } from '../app-lifecycle/identity/app-version'
import {
  KAIRO_FIRST_VERSION,
  isInheritedUpstreamAppVersion,
  isKairoLineAppVersion
} from '../app-lifecycle/identity/kairo-version'

/** The first inherited release with SQLite profile storage. Kairo's own line starts after it. */
export const INHERITED_SQLITE_PROFILE_RELEASE_FLOOR = '1.4.214'
/** Kairo's first release contains the same SQLite profile storage. */
export const SQLITE_PROFILE_RELEASE_FLOOR = KAIRO_FIRST_VERSION

function hasSqliteProfileStorage(version: string): boolean {
  if (isInheritedUpstreamAppVersion(version)) {
    return hasReachedAppVersion(version, INHERITED_SQLITE_PROFILE_RELEASE_FLOOR)
  }
  return isKairoLineAppVersion(version)
}

export function profileStateBuildCompatibilityError(
  currentVersion: string,
  targetVersion: string
): string | null {
  if (!hasSqliteProfileStorage(currentVersion) || hasSqliteProfileStorage(targetVersion)) {
    return null
  }
  return 'This build predates SQLite profile storage. Quit Kairo and run the current CLI’s “orca profile state rollback --latest-json --profile-id <id>” for each profile before installing it manually.'
}
