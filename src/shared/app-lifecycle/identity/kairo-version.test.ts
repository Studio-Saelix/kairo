import { expect, it } from 'vitest'
import {
  compareKairoAppVersions,
  hasReachedKairoAppVersion,
  isInheritedUpstreamAppVersion
} from './kairo-version'

it('orders every Kairo line version after the inherited 1.4.x line', () => {
  expect(compareKairoAppVersions('1.0.0', '1.4.286')).toBeGreaterThan(0)
  expect(compareKairoAppVersions('1.4.214', '1.0.0')).toBeLessThan(0)
  expect(compareKairoAppVersions('1.0.1', '1.0.0')).toBeGreaterThan(0)
  expect(compareKairoAppVersions('0.1.0', '1.4.214')).toBeGreaterThan(0)
  expect(isInheritedUpstreamAppVersion('1.4.214')).toBe(true)
  expect(isInheritedUpstreamAppVersion('1.0.0')).toBe(false)
})

it('orders semver inside the Kairo line', () => {
  expect(hasReachedKairoAppVersion('1.0.0', '1.0.0')).toBe(true)
  expect(hasReachedKairoAppVersion('1.0.1', '1.0.0')).toBe(true)
  expect(hasReachedKairoAppVersion('0.9.0', '1.0.0')).toBe(false)
  expect(hasReachedKairoAppVersion('1.0.0-rc.1', '1.0.0')).toBe(false)
})
