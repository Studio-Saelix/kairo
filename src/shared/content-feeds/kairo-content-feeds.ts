// Kairo-owned content feed endpoints. Feeds are tracked files served by GitHub from this repo,
// so publishing content never needs a server, a deployment, or an app release.
import {
  KAIRO_RELEASES_REPOSITORY,
  KAIRO_RELEASES_TAG_PATH,
  KAIRO_RELEASES_URL
} from '../releases/kairo-releases'

const GITHUB_RAW_ORIGIN = 'https://raw.githubusercontent.com'
const KAIRO_REPOSITORY_PATH = `/${KAIRO_RELEASES_REPOSITORY}/`
const DEFAULT_BRANCH = 'main'

export const KAIRO_CONTENT_FEEDS_RAW_BASE = `${GITHUB_RAW_ORIGIN}${KAIRO_REPOSITORY_PATH}${DEFAULT_BRANCH}/src/shared/content-feeds`

// The signing workflow publishes the feed and its detached signature here; only that workflow writes it.
export const KAIRO_SIGNED_CONTENT_FEED_BRANCH = 'content-feed'
export const KAIRO_SIGNED_CONTENT_FEEDS_RAW_BASE = `${GITHUB_RAW_ORIGIN}${KAIRO_REPOSITORY_PATH}${KAIRO_SIGNED_CONTENT_FEED_BRANCH}/src/shared/content-feeds`

export const KAIRO_CHANGELOG_FEED_URL = `${KAIRO_CONTENT_FEEDS_RAW_BASE}/changelog.json`
export const KAIRO_NUDGE_FEED_URL = `${KAIRO_SIGNED_CONTENT_FEEDS_RAW_BASE}/nudge.json`
export const KAIRO_NUDGE_FEED_SIGNATURE_URL = `${KAIRO_NUDGE_FEED_URL}.sig`
// The bundled fallback and the published list are the same tracked file.
export const KAIRO_AGENT_MODEL_REQUIREMENTS_FEED_URL = `${GITHUB_RAW_ORIGIN}${KAIRO_REPOSITORY_PATH}${DEFAULT_BRANCH}/src/main/agent-cli-update/agent-cli-model-requirements.json`

export const KAIRO_CHANGELOG_PAGE_URL = `${KAIRO_RELEASES_URL}/releases`

/**
 * True only for an https URL inside this Kairo repository. Content feeds, media, and release
 * notes links all pass through here, so a feed cannot make the app contact an upstream host.
 */
export function isKairoContentFeedUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      return false
    }
    if (parsed.host === 'raw.githubusercontent.com') {
      return parsed.pathname.startsWith(KAIRO_REPOSITORY_PATH)
    }
    if (parsed.host === 'github.com') {
      return (
        parsed.pathname === `/${KAIRO_RELEASES_REPOSITORY}` ||
        parsed.pathname.startsWith(KAIRO_REPOSITORY_PATH)
      )
    }
    return false
  } catch {
    return false
  }
}

/** True only for this repository's release-tag page for `version` (with or without a leading v). */
export function isKairoReleaseNotesUrl(url: string, version: string): boolean {
  try {
    const parsed = new URL(url)
    if (
      !isKairoContentFeedUrl(url) ||
      parsed.host !== 'github.com' ||
      parsed.search !== '' ||
      parsed.hash !== ''
    ) {
      return false
    }
    if (!parsed.pathname.startsWith(KAIRO_RELEASES_TAG_PATH)) {
      return false
    }
    const tag = decodeURIComponent(parsed.pathname.slice(KAIRO_RELEASES_TAG_PATH.length))
    return tag === version || tag === `v${version}`
  } catch {
    return false
  }
}
