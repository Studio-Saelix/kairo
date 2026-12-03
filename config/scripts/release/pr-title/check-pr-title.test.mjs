import { expect, it } from 'vitest'
import { validatePullRequestTitle } from './check-pr-title.mjs'

it('accepts conventional titles for normal and sync pull requests', () => {
  expect(validatePullRequestTitle('feat(vault): add a workspace')).toBeNull()
  expect(validatePullRequestTitle('fix: stop a stale tag')).toBeNull()
  expect(validatePullRequestTitle('chore(sync): sync upstream v1.4.287')).toBeNull()
  expect(validatePullRequestTitle('chore!: drop the legacy protocol')).toBeNull()
  expect(validatePullRequestTitle('chore: release 0.1.1')).toBeNull()
})

it('rejects titles that release-please would not parse or would parse as the wrong type', () => {
  expect(validatePullRequestTitle('Add a workspace')).toMatch(/conventional commit/)
  expect(validatePullRequestTitle('feature: add a workspace')).toMatch(/conventional commit/)
  expect(validatePullRequestTitle('feat:')).toMatch(/conventional commit/)
  expect(validatePullRequestTitle('feat(): empty scope')).toMatch(/conventional commit/)
  expect(validatePullRequestTitle(' feat: leading space')).toMatch(/whitespace/)
  expect(validatePullRequestTitle('')).toMatch(/empty/)
})
