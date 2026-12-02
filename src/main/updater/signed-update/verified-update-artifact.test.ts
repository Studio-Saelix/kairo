import { describe, expect, it } from 'vitest'
import {
  isVerifiedUpdateArtifactForInstall,
  type VerifiedUpdateArtifact
} from './verified-update-artifact'

const ARTIFACT: VerifiedUpdateArtifact = {
  version: '1.4.215',
  path: '/cache/pending/kairo-linux.AppImage',
  kid: 'kairo-1'
}

describe('verified update artifact', () => {
  it('accepts only the exact version and path the gate verified', () => {
    expect(isVerifiedUpdateArtifactForInstall(ARTIFACT, '1.4.215', ARTIFACT.path)).toBe(true)
    expect(isVerifiedUpdateArtifactForInstall(ARTIFACT, '1.4.216', ARTIFACT.path)).toBe(false)
    expect(
      isVerifiedUpdateArtifactForInstall(ARTIFACT, '1.4.215', '/cache/pending/replaced.AppImage')
    ).toBe(false)
  })

  it('refuses an obsolete or unverified download with no cached verdict', () => {
    // An update-downloaded event marked obsolete leaves no verdict for the pending path.
    expect(isVerifiedUpdateArtifactForInstall(null, '9.9.9', ARTIFACT.path)).toBe(false)
    expect(isVerifiedUpdateArtifactForInstall(null, '9.9.9', null)).toBe(false)
  })
})
