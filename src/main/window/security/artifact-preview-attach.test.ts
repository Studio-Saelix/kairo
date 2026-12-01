import { describe, expect, it } from 'vitest'
import { ARTIFACT_PREVIEW_PARTITION } from '../../../shared/artifacts/artifact-preview-partition'
import {
  hardenArtifactPreviewGuestPreferences,
  isAdmissibleArtifactPreviewAttach
} from './artifact-preview-attach'

describe('artifact preview attach', () => {
  it('admits only its own non-persistent partition and a page origin', () => {
    expect(ARTIFACT_PREVIEW_PARTITION.startsWith('persist:')).toBe(false)
    expect(
      isAdmissibleArtifactPreviewAttach(
        ARTIFACT_PREVIEW_PARTITION,
        'https://artifacts.example.test/a/slug?embed=1'
      )
    ).toBe(true)
    expect(
      isAdmissibleArtifactPreviewAttach(ARTIFACT_PREVIEW_PARTITION, 'http://127.0.0.1:8081/a/slug')
    ).toBe(true)
    expect(
      isAdmissibleArtifactPreviewAttach(
        ARTIFACT_PREVIEW_PARTITION,
        'http://artifacts.example.test/a/slug'
      )
    ).toBe(false)
    expect(
      isAdmissibleArtifactPreviewAttach(ARTIFACT_PREVIEW_PARTITION, 'file:///etc/passwd')
    ).toBe(false)
    expect(
      isAdmissibleArtifactPreviewAttach(ARTIFACT_PREVIEW_PARTITION, 'javascript:alert(1)')
    ).toBe(false)
    expect(
      isAdmissibleArtifactPreviewAttach('persist:main', 'https://artifacts.example.test/a/slug')
    ).toBe(false)
  })

  it('pins sandboxed, preload-free preferences over renderer markup', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture deliberately carries hostile renderer values the gate must overwrite.
    const requested = {
      partition: 'persist:main',
      preload: '/tmp/evil-preload.js',
      preloadURL: 'file:///tmp/evil-preload.js',
      nodeIntegration: true,
      sandbox: false,
      contextIsolation: false,
      webviewTag: true,
      additionalArguments: ['--evil']
    } as Electron.WebPreferences
    hardenArtifactPreviewGuestPreferences(requested, ARTIFACT_PREVIEW_PARTITION)
    expect(requested.partition).toBe(ARTIFACT_PREVIEW_PARTITION)
    expect(requested.sandbox).toBe(true)
    expect(requested.nodeIntegration).toBe(false)
    expect(requested.contextIsolation).toBe(true)
    expect(requested.webSecurity).toBe(true)
    expect(requested.allowRunningInsecureContent).toBe(false)
    expect(requested.webviewTag).toBe(false)
    expect(requested.disableDialogs).toBe(true)
    expect(requested.preload).toBeUndefined()
    expect('preload' in requested).toBe(false)
    expect('preloadURL' in requested).toBe(false)
    expect(requested.additionalArguments).toBeUndefined()
  })
})
