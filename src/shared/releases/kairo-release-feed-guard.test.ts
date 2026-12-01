import { describe, expect, it } from 'vitest'
import { isKairoReleaseDownloadUrl } from './kairo-release-feed-guard'
import {
  getKairoReleaseDownloadUrl,
  KAIRO_ADHOC_RELEASES_REPOSITORY,
  KAIRO_DAILY_RELEASES_REPOSITORY,
  KAIRO_HOURLY_RELEASES_REPOSITORY
} from './kairo-releases'

describe('Kairo release feed guard', () => {
  it('accepts stable, RC and dedicated dev-channel download bases', () => {
    expect(isKairoReleaseDownloadUrl(getKairoReleaseDownloadUrl('v1.2.3'))).toBe(true)
    for (const repo of [
      KAIRO_HOURLY_RELEASES_REPOSITORY,
      KAIRO_DAILY_RELEASES_REPOSITORY,
      KAIRO_ADHOC_RELEASES_REPOSITORY
    ]) {
      expect(isKairoReleaseDownloadUrl(`https://github.com/${repo}/releases/download/v1.2.3`)).toBe(
        true
      )
    }
  })

  it('refuses upstream Orca and non-GitHub hosts', () => {
    expect(
      isKairoReleaseDownloadUrl('https://github.com/stablyai/orca/releases/download/v1.2.3')
    ).toBe(false)
    expect(isKairoReleaseDownloadUrl('https://example.test/kairo/releases/download/v1.2.3')).toBe(
      false
    )
    expect(
      isKairoReleaseDownloadUrl('http://github.com/Studio-Saelix/kairo/releases/download/v1')
    ).toBe(false)
    expect(isKairoReleaseDownloadUrl('not a url')).toBe(false)
  })
})
