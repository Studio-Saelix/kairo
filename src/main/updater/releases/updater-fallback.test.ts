import { expect, it } from 'vitest'
import { compareVersions } from './updater-fallback'

it('orders the Kairo line after inherited upstream releases', () => {
  expect(compareVersions('1.0.0', '1.4.214')).toBeGreaterThan(0)
  expect(compareVersions('1.4.214', '1.0.0')).toBeLessThan(0)
  expect(compareVersions('1.0.1', '1.0.0')).toBeGreaterThan(0)
  expect(compareVersions('1.0.0', '1.0.0')).toBe(0)
})
