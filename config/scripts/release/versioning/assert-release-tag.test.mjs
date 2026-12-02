import { expect, it } from 'vitest'
import { assertReleaseTagMatchesPackage } from './assert-release-tag.mjs'

it('accepts only the tag that matches the package version exactly', () => {
  expect(assertReleaseTagMatchesPackage('v1.0.0', '1.0.0')).toBe('v1.0.0')
  expect(() => assertReleaseTagMatchesPackage('v1.0.1', '1.0.0')).toThrow(/does not match/)
  expect(() => assertReleaseTagMatchesPackage('1.0.0', '1.0.0')).toThrow(/must be vX.Y.Z/)
  expect(() => assertReleaseTagMatchesPackage('v1.0.0-rc.1', '1.0.0')).toThrow(/must be vX.Y.Z/)
  expect(() => assertReleaseTagMatchesPackage('', '1.0.0')).toThrow(/missing/)
})
