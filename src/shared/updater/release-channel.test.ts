import { describe, expect, it } from 'vitest'
import {
  MAIN_RELEASE_REPO,
  getReleaseRepoForChannel,
  getVersionChannel,
  hasDedicatedReleaseRepo,
  isReleaseChannel,
  parseDevBuildStamp,
  sortReleaseBuildsNewestFirst,
  type ReleaseBuild
} from './release-channel'

// The daily channel was retired; installs and settings from that era must degrade to the main release feed.
describe('retired daily release channel', () => {
  const legacyDailyVersion = '1.4.178-daily.202611281200'

  it('rejects a persisted daily override', () => {
    expect(isReleaseChannel('daily')).toBe(false)
    expect(isReleaseChannel('rc')).toBe(true)
  })

  it('routes an installed daily build to the main repo as a prerelease', () => {
    const channel = getVersionChannel(legacyDailyVersion)
    expect(channel).toBe('rc')
    expect(channel && hasDedicatedReleaseRepo(channel)).toBe(false)
    expect(parseDevBuildStamp(legacyDailyVersion)).toBeNull()
    expect(getReleaseRepoForChannel(channel ?? 'stable')).toBe(MAIN_RELEASE_REPO)
  })

  it('still classifies the remaining dev channels', () => {
    expect(getVersionChannel('1.4.178-hourly.202611281200')).toBe('hourly')
    expect(getVersionChannel('v1.4.178-adhoc.20261128120000')).toBe('adhoc')
  })

  it('sorts a Kairo release above inherited upstream builds in the picker', () => {
    const build = (tag: string, version: string): ReleaseBuild => ({
      tag,
      version,
      channel: 'stable',
      name: null,
      publishedAt: null,
      releaseUrl: `https://example.test/${tag}`,
      installerUrl: null
    })
    const sorted = sortReleaseBuildsNewestFirst([
      build('v1.4.286', '1.4.286'),
      build('v0.1.0', '0.1.0')
    ])
    expect(sorted.map((entry) => entry.tag)).toEqual(['v0.1.0', 'v1.4.286'])
  })
})
