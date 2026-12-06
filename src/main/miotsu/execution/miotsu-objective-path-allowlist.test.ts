import { describe, expect, it } from 'vitest'
import { objectiveDiffViolation, pathAllowedByObjective } from './miotsu-objective-path-allowlist'

describe('objective path allowlist', () => {
  it('accepts files under a declared prefix and rejects every other changed file', () => {
    const allowed = ['src/**', 'docs/guide.md']
    expect(pathAllowedByObjective('src/main/app.ts', allowed)).toBe(true)
    expect(pathAllowedByObjective('docs/guide.md', allowed)).toBe(true)
    expect(pathAllowedByObjective('docs/other.md', allowed)).toBe(false)
    expect(pathAllowedByObjective('package.json', allowed)).toBe(false)
    // A path that can escape the worktree never satisfies src/**.
    expect(pathAllowedByObjective('src/../../secrets.txt', allowed)).toBe(false)
    expect(pathAllowedByObjective('src/./main.ts', allowed)).toBe(false)
    // No allowlist still refuses a path that can escape the worktree.
    expect(pathAllowedByObjective('anything.ts', [])).toBe(true)
    expect(pathAllowedByObjective('src/%2e%2e/secret', [])).toBe(false)
    expect(pathAllowedByObjective('src/%2E%2E/secret', [])).toBe(false)
    expect(pathAllowedByObjective('src/%2e%2e/secret', ['src/**'])).toBe(false)
  })

  it('rejects an observed diff outside the allowlist or over the file budget', () => {
    expect(objectiveDiffViolation(['src/a.ts'], ['src/**'], 2)).toBeNull()
    expect(objectiveDiffViolation(['src/a.ts', 'package.json'], ['src/**'], 2)).toContain(
      'package.json'
    )
    expect(objectiveDiffViolation(['src/a.ts', 'src/b.ts', 'src/c.ts'], ['src/**'], 2)).toContain(
      'files_limit'
    )
  })
})
