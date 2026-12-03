import { expect, it } from 'vitest'
import { profileStateBuildCompatibilityError } from './profile-state-build-compatibility'

it('allows the Kairo reset over an inherited SQLite profile', () => {
  expect(profileStateBuildCompatibilityError('1.4.214', '0.1.0')).toBeNull()
  expect(profileStateBuildCompatibilityError('0.1.0', '0.1.1')).toBeNull()
})

it('refuses a build before SQLite profile storage', () => {
  expect(profileStateBuildCompatibilityError('0.1.0', '0.0.9')).toMatch(/predates SQLite/)
  expect(profileStateBuildCompatibilityError('1.4.214', '0.0.9')).toMatch(/predates SQLite/)
  expect(profileStateBuildCompatibilityError('1.4.214', '1.4.213')).toMatch(/predates SQLite/)
})

it('does not treat a historical upstream 1.3.x build as SQLite-capable', () => {
  expect(profileStateBuildCompatibilityError('0.1.0', '1.3.51')).toMatch(/predates SQLite/)
  expect(profileStateBuildCompatibilityError('1.4.214', '1.3.51')).toMatch(/predates SQLite/)
})
