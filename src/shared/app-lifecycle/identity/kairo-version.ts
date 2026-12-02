import policy from './kairo-version-policy.json'
import { compareAppVersions, isValidAppVersion } from './app-version'

/**
 * Kairo's own product line starts below every inherited upstream release, so plain semver would
 * read a fresh Kairo install as older than the 1.4.x build it replaced. Ordering therefore treats
 * the inherited upstream range as one predecessor line and compares semver inside a line.
 */
export const KAIRO_FIRST_VERSION: string = policy.firstKairoVersion
export const KAIRO_UPSTREAM_BASE_VERSION: string = policy.upstream.baseVersion
export const KAIRO_UPSTREAM_BASE_TAG: string = policy.upstream.baseTag
export const KAIRO_INHERITED_VERSION_MINIMUM: string =
  policy.versionReset.inheritedVersionRange.minimum
export const KAIRO_INHERITED_VERSION_MAXIMUM: string =
  policy.versionReset.inheritedVersionRange.maximum

/** True for the 1.4.x releases Kairo inherited from upstream before its own version reset. */
export function isInheritedUpstreamAppVersion(version: string): boolean {
  return (
    isValidAppVersion(version) &&
    compareAppVersions(version, KAIRO_INHERITED_VERSION_MINIMUM) >= 0 &&
    compareAppVersions(version, KAIRO_INHERITED_VERSION_MAXIMUM) <= 0
  )
}

/** Returns negative if left is older, 0 if equal, positive if left is newer. */
export function compareKairoAppVersions(left: string, right: string): number {
  const leftInherited = isInheritedUpstreamAppVersion(left)
  const rightInherited = isInheritedUpstreamAppVersion(right)
  if (leftInherited !== rightInherited) {
    return leftInherited ? -1 : 1
  }
  return compareAppVersions(left, right)
}

/** True when `current` is at or past `target`. Unparseable or absent versions never qualify. */
export function hasReachedKairoAppVersion(current: string, target: string | null): boolean {
  return (
    target !== null &&
    isValidAppVersion(current) &&
    isValidAppVersion(target) &&
    compareKairoAppVersions(current, target) >= 0
  )
}
