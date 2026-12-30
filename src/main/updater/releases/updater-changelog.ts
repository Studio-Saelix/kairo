import { mainSessionFetch } from '../../network/main-session-fetch'
import { z } from 'zod'
import type { ChangelogData } from '../../../shared/updater/update-status-types'
import { APPLICATION_CHANGELOG_CONFIGURED } from '../../../shared/application-external-services-policy'
import {
  KAIRO_CHANGELOG_FEED_URL,
  KAIRO_CHANGELOG_PAGE_URL,
  isKairoContentFeedUrl,
  isKairoReleaseNotesUrl
} from '../../../shared/content-feeds/kairo-content-feeds'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { fetchKairoContentFeedJson } from '../../content-feeds/fetch-kairo-content-feed'
import { compareVersions, isValidVersion } from './updater-fallback'

const changelogEntrySchema = lazyZodSchema(() =>
  z
    .object({
      version: z.string().refine(isValidVersion),
      title: z.string().min(1).max(200),
      description: z.string().min(1).max(4000),
      // Accepted for older publishers but never used: the unsigned changelog must not pick media.
      mediaUrl: z.string().url().max(2048).refine(isKairoContentFeedUrl).optional(),
      releaseNotesUrl: z.string().url().max(2048).refine(isKairoContentFeedUrl)
    })
    .strict()
)

const changelogFeedSchema = lazyZodSchema(() => z.array(changelogEntrySchema).max(200))

export async function fetchChangelog(
  incomingVersion: string,
  localVersion: string
): Promise<ChangelogData | null> {
  if (!APPLICATION_CHANGELOG_CONFIGURED) {
    return null
  }
  let json: unknown
  try {
    json = await fetchKairoContentFeedJson(KAIRO_CHANGELOG_FEED_URL, {
      fetchImpl: (url, init) => mainSessionFetch(url, init)
    })
  } catch {
    return null
  }
  const parsed = changelogFeedSchema.safeParse(json)
  if (!parsed.success) {
    return null
  }
  // An unsigned feed may not choose the link target or media: keep a release-tag URL for this
  // version only, and drop media so the renderer never loads it with site credentials.
  const entries = parsed.data.map(({ mediaUrl: _mediaUrl, ...entry }) => ({
    ...entry,
    releaseNotesUrl: isKairoReleaseNotesUrl(entry.releaseNotesUrl, entry.version)
      ? entry.releaseNotesUrl
      : KAIRO_CHANGELOG_PAGE_URL
  }))

  const localIndex = entries.findIndex((e) => e.version === localVersion)

  const incomingIndex = entries.findIndex((e) => e.version === incomingVersion)
  if (incomingIndex !== -1) {
    const releasesBehind =
      localIndex === -1 ? null : localIndex - incomingIndex > 0 ? localIndex - incomingIndex : null
    const { version: _, ...release } = entries[incomingIndex]
    return { release, releasesBehind }
  }

  // An unlisted release reuses a recent highlight the user may not have seen.
  for (let i = 0; i < entries.length; i++) {
    const candidate = entries[i]
    if (compareVersions(candidate.version, incomingVersion) > 0) {
      continue
    }

    // Users may have missed their current version's card; reject only older highlights.
    if (localIndex !== -1) {
      if (localIndex < i) {
        continue
      }
    } else if (compareVersions(localVersion, candidate.version) >= 0) {
      // compareVersions also returns zero for unparseable versions; skip uncertain matches.
      continue
    }

    // An unlisted incoming update starts at zero, so count the older entries the user skipped.
    const releasesBehind = localIndex === -1 ? null : localIndex > 0 ? localIndex : null
    const { version: _, ...release } = candidate
    // Fallback content may not match the incoming version; link to the full changelog.
    return { release: { ...release, releaseNotesUrl: KAIRO_CHANGELOG_PAGE_URL }, releasesBehind }
  }

  return null
}
