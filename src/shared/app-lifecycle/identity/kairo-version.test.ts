import { expect, it } from 'vitest'
import {
  compareKairoAppVersions,
  hasReachedKairoAppVersion,
  isInheritedUpstreamAppVersion,
  isKairoLineAppVersion
} from './kairo-version'

it('orders every Kairo line version after the whole inherited 1.4.x line', () => {
  expect(compareKairoAppVersions('0.1.0', '1.4.286')).toBeGreaterThan(0)
  expect(compareKairoAppVersions('0.1.0', '1.4.287')).toBeGreaterThan(0)
  expect(compareKairoAppVersions('0.1.0', '1.4.0-rc.1')).toBeGreaterThan(0)
  expect(compareKairoAppVersions('1.4.287', '0.1.0')).toBeLessThan(0)
  expect(compareKairoAppVersions('1.4.214', '0.1.0')).toBeLessThan(0)
  expect(compareKairoAppVersions('0.1.1', '0.1.0')).toBeGreaterThan(0)
  expect(isInheritedUpstreamAppVersion('1.4.214')).toBe(true)
  expect(isInheritedUpstreamAppVersion('1.4.287')).toBe(true)
  expect(isInheritedUpstreamAppVersion('1.4.0-rc.1')).toBe(true)
  expect(isInheritedUpstreamAppVersion('1.5.0')).toBe(false)
  expect(isInheritedUpstreamAppVersion('0.1.0')).toBe(false)
})

it('orders semver inside the Kairo line', () => {
  expect(hasReachedKairoAppVersion('0.1.0', '0.1.0')).toBe(true)
  expect(hasReachedKairoAppVersion('0.1.1', '0.1.0')).toBe(true)
  expect(hasReachedKairoAppVersion('0.0.9', '0.1.0')).toBe(false)
  expect(hasReachedKairoAppVersion('0.1.0-rc.1', '0.1.0')).toBe(false)
})

it('recognizes only the current Kairo major as the real Kairo line', () => {
  expect(isKairoLineAppVersion('0.1.0')).toBe(true)
  expect(isKairoLineAppVersion('0.2.0')).toBe(true)
  expect(isKairoLineAppVersion('0.0.9')).toBe(false)
  expect(isKairoLineAppVersion('1.3.51')).toBe(false)
  expect(isKairoLineAppVersion('1.4.214')).toBe(false)
  expect(isKairoLineAppVersion('1.5.0')).toBe(false)
})
