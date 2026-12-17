import { expect, it } from 'vitest'
import { predatesSqliteProfileStorage } from './profile-state-build-compatibility'

it('allows the Kairo reset over an inherited SQLite profile', () => {
  expect(predatesSqliteProfileStorage('1.4.214', '0.1.0')).toBe(false)
  expect(predatesSqliteProfileStorage('0.1.0', '0.1.1')).toBe(false)
})

it('refuses a build before SQLite profile storage', () => {
  expect(predatesSqliteProfileStorage('0.1.0', '0.0.9')).toBe(true)
  expect(predatesSqliteProfileStorage('1.4.214', '0.0.9')).toBe(true)
  expect(predatesSqliteProfileStorage('1.4.214', '1.4.213')).toBe(true)
})

it('does not treat a historical upstream 1.3.x build as SQLite-capable', () => {
  expect(predatesSqliteProfileStorage('0.1.0', '1.3.51')).toBe(true)
  expect(predatesSqliteProfileStorage('1.4.214', '1.3.51')).toBe(true)
})
