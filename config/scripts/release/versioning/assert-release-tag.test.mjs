import { expect, it } from 'vitest'
import {
  assertHeadMatchesTag,
  assertKairoReleaseAnnotation,
  assertReleaseTagMatchesPackage
} from './assert-release-tag.mjs'

const policy = {
  kairoLine: { major: 0 },
  versionReset: { upstreamReservedLine: { major: 1, minor: 4 } }
}

it('accepts only the tag that matches the package version exactly', () => {
  expect(assertReleaseTagMatchesPackage('v0.1.0', '0.1.0', policy)).toBe('v0.1.0')
  expect(() => assertReleaseTagMatchesPackage('v0.1.1', '0.1.0', policy)).toThrow(/does not match/)
  expect(() => assertReleaseTagMatchesPackage('0.1.0', '0.1.0', policy)).toThrow(/must be vX.Y.Z/)
  expect(() => assertReleaseTagMatchesPackage('v0.1.0-rc.1', '0.1.0', policy)).toThrow(
    /must be vX.Y.Z/
  )
  expect(() => assertReleaseTagMatchesPackage('', '0.1.0', policy)).toThrow(/missing/)
})

it('refuses a Kairo version inside the reserved inherited upstream line', () => {
  expect(() => assertReleaseTagMatchesPackage('v1.4.287', '1.4.287', policy)).toThrow(
    /reserved inherited upstream 1\.4\.x line/
  )
  expect(() => assertReleaseTagMatchesPackage('v0.1.0', '0.1.0', policy)).not.toThrow()
})

it('refuses a package version outside the current Kairo major', () => {
  expect(() => assertReleaseTagMatchesPackage('v1.3.51', '1.3.51', policy)).toThrow(
    /outside Kairo line 0\.x/
  )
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

it('requires the checkout to be the tag commit', () => {
  expect(assertHeadMatchesTag('v0.1.0', 'abc', 'abc')).toBeUndefined()
  expect(() => assertHeadMatchesTag('v0.1.0', 'branch-head', 'tag-head')).toThrow(
    /checked-out HEAD branch-head is not release tag v0\.1\.0/
  )
})
