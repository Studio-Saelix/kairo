import { expect, it } from 'vitest'
import { laterVersion } from './legacy-retirement/journal-legacy-retirement-held'

it('treats a Kairo build as later than the inherited profile that converted it', () => {
  expect(laterVersion('0.1.0', '1.4.214')).toBe(true)
  expect(laterVersion('0.1.0', '0.1.0')).toBe(false)
  expect(laterVersion('1.4.214', '0.1.0')).toBe(false)
})
