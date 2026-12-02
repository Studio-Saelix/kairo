import { expect, it } from 'vitest'
import { manualUpdateCopy } from './manual-update-copy'

it('uses AppImage copy only for an AppImage install', () => {
  const copy = manualUpdateCopy('non-root')
  expect(copy.titleFallback).toContain('Kairo AppImage')
  expect(copy.statusFallback).toContain('AppImage')
})

it('uses package-manager copy for deb and rpm installs', () => {
  expect(manualUpdateCopy('deb').titleFallback).toContain('deb package')
  expect(manualUpdateCopy('deb').statusFallback).toContain('deb package')
  expect(manualUpdateCopy('rpm').titleFallback).toContain('rpm package')
  expect(manualUpdateCopy('rpm').statusFallback).toContain('rpm package')
})

it('falls back to generic copy when the package type is unknown', () => {
  expect(manualUpdateCopy(null).titleFallback).toBe(
    'This build does not check for updates. Install newer Kairo versions from the release page.'
  )
  expect(manualUpdateCopy('unusable').titleFallback).not.toContain('AppImage')
})
