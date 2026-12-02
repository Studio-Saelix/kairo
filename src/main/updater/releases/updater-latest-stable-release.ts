import { PROTOCOL_VERSION } from '../../daemon/protocol/daemon-protocol-version'
import { normalizeTagToVersion } from '../../../shared/updater/release-channel'
import {
  KAIRO_RELEASES_LATEST_URL,
  KAIRO_RELEASES_TAG_PATH
} from '../../../shared/releases/kairo-releases'
import { isPrereleaseVersion, isValidVersion } from './updater-fallback'
import { getPlatformManifestStatus, requestReleaseHead } from './updater-release-readiness'
import { isHeldForDaemonProtocol } from './updater-daemon-protocol-hold'

export type LatestStableReleaseTagResult = {
  tag: string | null
  /** The latest stable tag, held because it would downgrade the daemon protocol. */
  daemonProtocolHeldTag?: string
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export async function fetchLatestStableReleaseTag(
  currentVersion: string,
  runningDaemonProtocolVersion: number = PROTOCOL_VERSION
): Promise<LatestStableReleaseTagResult> {
  try {
    // Resolve only the release-page redirect; installer redirects continue on to signed storage URLs.
    const latestUrl = KAIRO_RELEASES_LATEST_URL
    const response = await requestReleaseHead(latestUrl)
    if (!response?.redirectUrl || response.statusCode < 300 || response.statusCode >= 400) {
      return { tag: null }
    }
    const target = new URL(response.redirectUrl, latestUrl)
    const tagPathRe = new RegExp(`^${escapeRegExp(KAIRO_RELEASES_TAG_PATH)}([^/]+)$`)
    const match = target.pathname.match(tagPathRe)
    if (target.origin !== new URL(latestUrl).origin || !match) {
      return { tag: null }
    }
    const tag = decodeURIComponent(match[1])
    const version = normalizeTagToVersion(tag)
    if (!isValidVersion(version) || isPrereleaseVersion(version)) {
      return { tag: null }
    }
    const manifest = await getPlatformManifestStatus(tag)
    if (manifest.readiness !== 'ready') {
      return { tag: null }
    }
    return isHeldForDaemonProtocol(currentVersion, runningDaemonProtocolVersion, version, manifest)
      ? { tag: null, daemonProtocolHeldTag: tag }
      : { tag }
  } catch {
    return { tag: null }
  }
}
