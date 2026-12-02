import policy from './kairo-version-policy.json'
import { appVersionMajorMinor, compareAppVersions, isValidAppVersion } from './app-version'

/**
 * Kairo's own product line starts below every inherited upstream release, so plain semver would
 * read a fresh Kairo install as older than the 1.4.x build it replaced. Ordering treats the whole
 * inherited upstream 1.4.x line, including later patches and prereleases, as one predecessor line,
 * then compares semver inside a line.
 */
export const KAIRO_FIRST_VERSION: string = policy.firstKairoVersion
export const KAIRO_LINE_MAJOR: number = policy.kairoLine.major
export const KAIRO_UPSTREAM_BASE_VERSION: string = policy.upstream.baseVersion
export const KAIRO_UPSTREAM_BASE_TAG: string = policy.upstream.baseTag
export const KAIRO_UPSTREAM_RESERVED_LINE: { major: number; minor: number } =
  policy.versionReset.upstreamReservedLine

/** True for every inherited upstream 1.4.x release, including patches and prereleases. */
export function isInheritedUpstreamAppVersion(version: string): boolean {
  const line = appVersionMajorMinor(version)
  return (
    line !== null &&
    line.major === KAIRO_UPSTREAM_RESERVED_LINE.major &&
    line.minor === KAIRO_UPSTREAM_RESERVED_LINE.minor
  )
}

/** True only for versions in Kairo's current product major, at or after its first release. */
export function isKairoLineAppVersion(version: string): boolean {
  const line = appVersionMajorMinor(version)
  return (
    line !== null &&
    line.major === KAIRO_LINE_MAJOR &&
    isValidAppVersion(version) &&
    compareAppVersions(version, KAIRO_FIRST_VERSION) >= 0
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
