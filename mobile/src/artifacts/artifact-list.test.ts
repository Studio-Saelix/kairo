import { expect, it } from 'vitest'
import { SHARE_URL_PATTERN } from './artifact-list'

it('accepts Kairo Cloud share links and rejects non-share URLs', () => {
  expect(SHARE_URL_PATTERN.test('https://kairo.saelix.com/a/abc_DEF-123')).toBe(true)
  expect(SHARE_URL_PATTERN.test('http://kairo.saelix.com/a/abc')).toBe(false)
  expect(SHARE_URL_PATTERN.test('https://kairo.saelix.com/b/abc')).toBe(false)
  expect(SHARE_URL_PATTERN.test('https://kairo.saelix.com/a/abc/extra')).toBe(false)
  expect(SHARE_URL_PATTERN.test('https://kairo.saelix.com/a/')).toBe(false)
  expect(SHARE_URL_PATTERN.test('https://kairo.saelix.com@evil.example/a/abc')).toBe(false)
  expect(SHARE_URL_PATTERN.test('https://evil.example\\@kairo.saelix.com/a/abc')).toBe(false)
})
