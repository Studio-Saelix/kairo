import {
  KAIRO_ADHOC_RELEASES_REPOSITORY,
  KAIRO_DAILY_RELEASES_REPOSITORY,
  KAIRO_HOURLY_RELEASES_REPOSITORY,
  KAIRO_RELEASES_REPOSITORY
} from './kairo-releases'

const KAIRO_RELEASE_REPOSITORIES: readonly string[] = [
  KAIRO_RELEASES_REPOSITORY,
  KAIRO_HOURLY_RELEASES_REPOSITORY,
  KAIRO_DAILY_RELEASES_REPOSITORY,
  KAIRO_ADHOC_RELEASES_REPOSITORY
]

/**
 * The updater may only reach a Kairo-owned release download base. A feed or signature URL for any
 * other repository is refused before a request is made, so upstream Orca can never be installed.
 */
export function isKairoReleaseDownloadUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' || parsed.host !== 'github.com') {
      return false
    }
    const match = parsed.pathname.match(
      /^\/([^/]+\/[^/]+)\/releases\/(?:download|latest\/download)(?:\/|$)/
    )
    return match ? KAIRO_RELEASE_REPOSITORIES.includes(match[1]) : false
  } catch {
    return false
  }
}
