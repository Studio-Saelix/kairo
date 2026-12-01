// @vitest-environment happy-dom
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ARTIFACT_PREVIEW_PARTITION } from '../../../../shared/artifacts/artifact-preview-partition'
import { ArtifactPreview } from './ArtifactPreview'

afterEach(cleanup)

describe('artifact preview isolation', () => {
  it('loads the shared page in the in-memory artifact partition with no preload', async () => {
    const { container } = render(
      <ArtifactPreview shareUrl="https://artifacts.example.test/a/slug" />
    )
    const webview = await waitFor(() => {
      const element = container.querySelector('webview')
      if (!element) {
        throw new Error('artifact preview did not attach a webview')
      }
      return element
    })
    expect(webview.getAttribute('partition')).toBe(ARTIFACT_PREVIEW_PARTITION)
    expect(webview.getAttribute('preload')).toBeNull()
    expect(webview.getAttribute('src')).toBe('https://artifacts.example.test/a/slug?embed=1')
  })
})
