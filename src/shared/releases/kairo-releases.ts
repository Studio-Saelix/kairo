// Single source of truth for Kairo-owned release endpoints. The updater is release-only today, but
// every consumer must resolve here so a flag flip can never install an upstream Orca binary.

export const KAIRO_RELEASES_OWNER = 'Studio-Saelix'
export const KAIRO_RELEASES_REPO = 'kairo'
export const KAIRO_RELEASES_REPOSITORY = `${KAIRO_RELEASES_OWNER}/${KAIRO_RELEASES_REPO}`

const GITHUB_WEB_ORIGIN = 'https://github.com'

export const KAIRO_RELEASES_URL = `${GITHUB_WEB_ORIGIN}/${KAIRO_RELEASES_REPOSITORY}`
export const KAIRO_RELEASES_API_BASE = `https://api.github.com/repos/${KAIRO_RELEASES_REPOSITORY}`
export const KAIRO_RELEASES_ATOM_FEED_URL = `${KAIRO_RELEASES_URL}/releases.atom`
export const KAIRO_RELEASES_LATEST_URL = `${KAIRO_RELEASES_URL}/releases/latest`
export const KAIRO_RELEASES_LATEST_DOWNLOAD_BASE = `${KAIRO_RELEASES_LATEST_URL}/download`
export const KAIRO_RELEASES_DOWNLOAD_BASE = `${KAIRO_RELEASES_URL}/releases/download`
export const KAIRO_RELEASES_TAG_URL = `${KAIRO_RELEASES_URL}/releases/tag`
/** Same-origin path prefix GitHub uses for a release tag in a release-page redirect. */
export const KAIRO_RELEASES_TAG_PATH = `/${KAIRO_RELEASES_REPOSITORY}/releases/tag/`

/** Dev channels publish outside the main repository; derive their slugs from the same owner. */
export const KAIRO_HOURLY_RELEASES_REPOSITORY = `${KAIRO_RELEASES_OWNER}/${KAIRO_RELEASES_REPO}-hourly`
export const KAIRO_DAILY_RELEASES_REPOSITORY = `${KAIRO_RELEASES_OWNER}/${KAIRO_RELEASES_REPO}-daily`
export const KAIRO_ADHOC_RELEASES_REPOSITORY = `${KAIRO_RELEASES_OWNER}/${KAIRO_RELEASES_REPO}-adhoc`

export function getKairoReleaseDownloadUrl(tag: string): string {
  return `${KAIRO_RELEASES_DOWNLOAD_BASE}/${encodeURIComponent(tag)}`
}
