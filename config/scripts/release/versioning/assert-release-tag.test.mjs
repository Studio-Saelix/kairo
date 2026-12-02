import { expect, it } from 'vitest'
import {
  assertKairoReleaseAnnotation,
  assertReleaseTagMatchesPackage
} from './assert-release-tag.mjs'

const reserved = { major: 1, minor: 4 }

it('accepts only the tag that matches the package version exactly', () => {
  expect(assertReleaseTagMatchesPackage('v0.1.0', '0.1.0', reserved)).toBe('v0.1.0')
  expect(() => assertReleaseTagMatchesPackage('v0.1.1', '0.1.0', reserved)).toThrow(
    /does not match/
  )
  expect(() => assertReleaseTagMatchesPackage('0.1.0', '0.1.0', reserved)).toThrow(/must be vX.Y.Z/)
  expect(() => assertReleaseTagMatchesPackage('v0.1.0-rc.1', '0.1.0', reserved)).toThrow(
    /must be vX.Y.Z/
  )
  expect(() => assertReleaseTagMatchesPackage('', '0.1.0', reserved)).toThrow(/missing/)
})

it('refuses a Kairo version inside the reserved inherited upstream line', () => {
  expect(() => assertReleaseTagMatchesPackage('v1.4.287', '1.4.287', reserved)).toThrow(
    /reserved inherited upstream 1\.4\.x line/
  )
  expect(() => assertReleaseTagMatchesPackage('v0.1.0', '0.1.0', reserved)).not.toThrow()
})

it('requires an annotated tag with the Kairo release marker', () => {
  expect(() => assertKairoReleaseAnnotation('v0.1.0', 'tag', 'Kairo release 0.1.0')).not.toThrow()
  expect(() => assertKairoReleaseAnnotation('v0.1.0', 'commit', 'Kairo release 0.1.0')).toThrow(
    /lightweight tag/
  )
  expect(() => assertKairoReleaseAnnotation('v0.1.0', 'tag', 'Release 0.1.0')).toThrow(
    /annotated message/
  )
})
